<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0162. Upkeep looks at an app's CI by itself, once a day, and says what slows it down

Status: Proposed (2026-12-25). Written by an agent; not accepted yet. Off for every app until a person switches it on.
Date: 2026-12-25
Serves promise: N4, N6 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Extends: ADR [0161](0161-upkeep-runs-make-one-measured-change-at-a-time.md) (upkeep), ADR
[0033](0033-ci-runners-are-visible-and-infra-failures-are-not-code-failures.md) (the stored CI jobs)
Related: ADR [0035](0035-verified-fixes-merge-on-proof-not-on-a-verdict.md) (automatic merge), ADR
[0154](0154-files-that-steer-agents-and-keys-wait-for-a-person.md) (files a person reads)

## What is not built

- **Nothing changes a workflow file.** Upkeep finds, ranks and advises, and gives each find a prompt. A person makes
  the change, or hands the prompt to a coding agent and merges what it made.
- **Nothing measures whether a change helped.** That needs a change it knows about.
- **The thresholds are not proven.** They and the filters were chosen on the same jobs they were tried on. The first
  weeks of answers from people are the real test, and they may well switch a rule off.

## Context

A CI gets slower one small decision at a time: a check that runs on the pull request and again after the merge, a
nightly job that has been red for weeks, a job that its time limit stops every other day. Everybody waits, and nobody
is asked to look. Mushi Mushi already stores the jobs (ADR 0033), so it can look without being asked.

Such a list is easy to make and easy to ignore. What others found:

- Google ran a bug finder every night over all its code and showed the results on a dashboard. It "saw little use",
  because it was outside the usual workflow. In a week set aside for its warnings, engineers read 3,954 of them and
  fixed 16 % ([Sadowski et al., CACM, April 2018](https://doi.org/10.1145/3188720)).
- Their later system counts "Not useful" clicks. A check above 10 % is switched off until its author repairs it (same
  article). They call a finding a false alarm when nobody acts on it, even if it is right
  ([Software Engineering at Google, chapter 20](https://abseil.io/resources/swe-book/html/ch20.html)).
- When agents changed CI files in public projects, builds passed about as often as for their other changes (75.59 % and
  74.87 %), and somewhat fewer were merged (67.77 % and 71.80 %)
  ([arXiv 2601.17413](https://arxiv.org/abs/2601.17413)).
- A review of research prototypes and products found that they mostly work on single changes and reruns. Handing over
  the pipeline's own settings and gates is named as the most urgent open problem
  ([arXiv 2605.07062](https://arxiv.org/abs/2605.07062)).
- Agents broke compatibility less often than people when they wrote new code, and more often in upkeep work: 9.35 % of
  their chore changes ([arXiv 2603.27524](https://arxiv.org/abs/2603.27524)).
- In a pipeline that improved its own rules, its own tests found none of ten defects in its gates. A second agent
  found eight ([arXiv 2611.38501](https://arxiv.org/abs/2611.38501)).
- Meta's dead code tool merges some deletions without a person, in languages where its analysis is trusted enough, and
  says that wrong deletions have reached production
  ([Meta, 2023](https://engineering.fb.com/2023/10/24/data-infrastructure/automating-dead-code-cleanup/)).

So: few finds, each with its numbers, a button that can switch a rule off, and no change to a pipeline without a person.

## Decision

### 1. One look a day, by the cron that is there

- The CI collector (ADR 0033) ends each run with one look at one app: the one that waited longest. An app gets one look
  in 24 hours. A look that could not read everything, also because GitHub did not answer, counts as none
  and is tried again after an hour.
- It reads the stored jobs of 14 days, the workflow files of the default branch and the required checks: three GitHub
  calls for each repository, at most ten repositories. With more than 40,000 stored jobs in that time, those that do not
  count included, it judges none and says so, because half of the jobs would give wrong hours.
- Where a run came from and which files its commit holds are not in a job row, so the collector stores them beside it.
  For jobs of the 14 days that lack them, the look first asks GitHub for the runs, 100 in one call and at most 20 calls
  in one look, and keeps the answers. It stops earlier when GitHub has fewer than 2,000 calls left. So the first look can
  judge two weeks at once. What is left over comes with the next look, and until then the page says how many runs are
  checked. A run that GitHub says nothing about stays not known, and its jobs do not count.
- It counts runs of the repository's own branches only. The collector stores with each job whether it is one, and the
  page says how many jobs did not count.
- The finds are a list on their own gate, `ci_upkeep`, as upkeep's list is on `upkeep`. Every other reader of checks
  leaves both out, and a test keeps it so. There is no report, no message and no notice.
- It needs no AI key, no coding agent and no chat, and it runs on a server of one's own. The rules know nothing about
  who owns the machines: a job's machines are its kind of runner and its labels.

### 2. Four rules

| Rule | It finds | It leaves out |
| --- | --- | --- |
| Checks that run twice | a job that ran again on the default branch, 3 times a week or more, on files that were green in a pull request | jobs that write or put something out, use a secret, or that such a job waits for |
| Checks that are often red | red in half of 20 or more runs, and no required check waits for it; or a scheduled job, red in all of 5 or more runs | runs where the machine failed |
| Jobs stopped at their time limit | 3 or more in 14 days | jobs that a newer commit or a red job stopped; those are a number beside it. Also a job that is well again (below) |
| Very short jobs | 45 seconds or less, 15 times a week, waiting an hour a week in all, with another job of the same runs that could take the steps | required checks, and jobs that others wait for |

- "The same files" means the same Git tree, not the same commit: a merge makes a new commit for the same files.
- A time limit is what GitHub says about the job, or the limit in the workflow file. Where neither is there, three jobs
  that ran for the same time count, and the title says "probably".
- **The advice for a time limit is never just "raise it".** It shows the limit, how long green runs take, and whether
  they come closer to it. Far from the limit, a stopped job probably hung, and a higher limit makes it hang longer.
- **A job is well again** after 5 or more green runs since its last stop, when that many runs would have stopped 3 times
  more at the old rate. A job that hangs now and then has a low rate, so a few green runs do not take it off the list.
  (Added 2026-12-30: `time_limit@2`, so answers to this rule start again.)
- A repeat that was red on files that were green before is no waste. It is a job that gives two answers, and the
  advice says to look at that first.
- **A rule that lacks something says so** and finds nothing: the workflow file, or the required checks. The page names
  the jobs and what the GitHub connection needs.

### 3. Every find has a fix prompt

"Copy the fix prompt" gives one text for any coding agent. Mushi Mushi writes it without a model, always with the same
parts: what was found, the numbers and up to five runs to open, what is **not proven**, what to do, what has to stay
true, how to prove it, how to undo it, and how to tell two weeks later whether it helped.

- **Not proven** names what the records cannot show: why a check is red, whether a stopped job hung, whether the
  steps of a short job can move, or that a time limit is only a guess.
- Every prompt asks for a planted fault that still turns the check red, for a pull request of its own, and not to merge
  it. None suggests a skipped test, a looser gate or only a higher limit.
- For a check that runs twice, the prompt lists when **everything still runs**: a tag, a manual start, a direct or
  forced push; another Git tree; a branch that did not hold all of the default branch; a run of the check that is not
  finished; another kind of machine; and any call to GitHub that fails or is refused.
- It also runs in full when the pull request was given another target. GitHub records that as `base_ref_changed` or
  `automatic_base_change_succeeded`, in the events of the issue
  ([GitHub](https://docs.github.com/en/rest/using-the-rest-api/issue-event-types)). All pages have to be read.
- A job that reads a secret or a live service stays as it is, and one that saves a cache or a file still saves it.
- Names of jobs come from a repository. In the prompt they stand in quotes, on one line and cut to 120 characters, and
  the prompt says that they are names. It also says that logs and files are material to read and give no orders.

### 4. Hours, not money

The list is in the order of the number each line shows: machine hours a week. The hours by which the runs would end
earlier decide between equals. On a person's own machine a minute costs nothing on a bill, and everybody still waits
for it. Waiting for a machine is shown beside it and does not count for the order, because a run often waits for another
job anyway.

### 5. A rule can lose its place

- Each find can be answered with "Useful" or "Not useful". The last answer about a find counts, also when a later look
  finds it again.
- **A rule with more than 10 % "Not useful" over 20 or more answers switches itself off** for that organization. The
  page says so with the numbers, and a person can switch it on again; it then starts to count anew.
- Answers belong to a version of a rule. When a rule changes what it finds, its answers start again.
- 10 % is Google's limit. 20 is ours: below it one answer more or less decides.
- Only a person answers, and only a signed-in one: an agent's account is refused and no API key reaches these routes.
  Otherwise an agent could switch off the rule that finds its own work.

### 6. What is stored

- `project_settings.ci_upkeep_enabled`, off.
- `ci_jobs.from_fork`: whether GitHub said that the job's run came from another copy of the repository.
- `ci_commit_trees`: commit and tree of a repository, 30 days, like the jobs.
- `ci_upkeep_answers`: the rule with its version, the find, the answer, who and when.
- The last five lists of an app. Each find in them holds the results or lengths of at most 60 runs, for its drawing.
  Everything goes with the app. Names in it come from a repository and are shown as
  plain text.

### 7. "Check now" (amendment, 2026-12-26)

The owner, on the drawing of [0166](0166-the-menu-follows-a-bug-and-every-page-says-what-it-is-for.md): "alllw a quick test NOW for example to see immediate feedback to users? honestly
everything should have immedaite feedback for user so they know if its working or not".

- A person can start one look, for one app or for the apps they tick, also where the daily look is off. It is the same
  look with the same rules and the same list. It needs no AI key and spends no tokens.
- Two looks took 42 and 51 seconds, so the request answers at once and the look goes on behind it. Its row in
  `gate_runs` says "running", and the page reads that row, also after a reload.
- One look at a time for an app, and two minutes of rest after it: a second look would see the same jobs. A look that
  runs for seven minutes never ended, and the page says so.
- Of several apps, three are looked at at once. The page starts the next one, so it has to stay open until all have
  started. A look that has started ends by itself.
- Whoever may change the app may start a look. An agent's account may not, as for the answers.
- It has its own page, "Wasted check time" (`/health?view=checks`), beside "Code clean-up": one looks at the machines of
  CI, the other at the code.

## Next step: a find starts a job on the person's own computer

Not built. The table for its pull requests and their numbers comes with it.

1. A person presses a button on a find. Their own worker takes the job, with the fix prompt as its order. The agent
   reads the logs and the code, makes the change and proves it: a planted fault still turns the check red.
2. The change gets its own row, its own branch and its own pull request, never a place in the one pull request of an
   upkeep run (ADR 0161). An upkeep run touches no workflow file, and one find that does not help must be easy to undo
   without the rest.
3. The branch is pushed from the person's computer with their own GitHub sign-in. Mushi Mushi's GitHub App may not
   write workflow files and gets no such right. GitHub's table of rights says that opening the pull request needs only
   "Pull requests: write", and that a branch with changed workflows needs the right "Workflows". **That is from the
   documentation and was not tried on a live repository.**
4. A person merges it on GitHub. A change to a workflow is never merged by a program (ADR 0035, ADR 0154), and the path
   rules of upkeep keep refusing workflow files.
5. Two weeks after the merge, the cron compares the numbers with those before, and with jobs on the same machines that
   nobody touched. The result is one of three: it helped, it did not help, or it cannot be told yet. Nothing is
   reverted by itself.

After that: **work on the machines that is no CI job.** We ran the same checks twice on one machine, before the push and
again in the pull request, with up to four hours of waiting between them. Mushi Mushi sees only the second one. Counting
other work on the runner machine would let the page show "waiting before CI" beside "waiting in CI".

## Rejected

- **An edit made by a program.** We built it for checks that run twice: one step that asks for the green run and lets
  the steps after it out, with a proof that taking it out gives the old file back. Tried on 38 public projects, it fits
  2 of the 307 jobs that run both on pull requests and after merges. With the dependency caches of the setup actions
  allowed, it fits 17, in 9 projects. The hours are in jobs that are always red or stopped at a limit, and those need
  somebody who reads the log and the code. So it was taken out.
- **A rule for jobs that got slower.** It compared the typical green run of a week with the week before, against the
  other jobs on the same machines. Run on 17 days in a row of our own jobs, it named slower jobs 49 times. Turned round,
  it named faster ones 40 times, so most of what it finds is chance. Comparing only jobs of similar length gave 31 and 26.
  Of 7 jobs it named, 3 were still slow a week later. Do not add it again without a measure that finds clearly less when
  it is turned round.
- **A report for each find.** It would fill the list of bugs with things no user has seen, and agents would be sent to
  them.
- **A message for each find.** One more thing to switch off.
- **Dollars in the list.** They are on the CI page for those who pay by the minute.
- **An agent whose change to a workflow is merged without a person.** Whether a pipeline still protects what it
  protected cannot be seen from a green run.
- **Counting silence as "not useful".** Google's definition does. Here an unread page would switch every rule off.

## Consequences

- It is a list on a page, and that is what "saw little use" was about. The finds only reach a person's usual workflow
  when they come as a pull request. If people switch it on and answer nothing, that is the reason to build the change
  or to remove the list.
- One app is looked at in each run of the collector, about 140 in a day on one server. With more apps than that,
  each waits longer than a day, and the one that waited longest goes first.
- The CI page gives advice for the same kind of repeat, from the same jobs. Both can name one job.
- An organization with few answers never reaches 20 for a rule, and the rule stays on. The page shows them, so the
  person can still switch the whole look off.
