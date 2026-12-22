# 0030. An independent Opus review gates merging a cloud agent's pull request

Status: Proposed Date: 2026-10-21

Related: migration `20261020172855_agent_pr_review.sql`, `_shared/fix-review.ts`,
`_shared/fix-review-db.ts`, `agent-pr-review/`, `POST /v1/admin/fixes/:id/merge`,
`POST /v1/admin/fixes/:id/review`, MCP `merge_fix` / `get_fix_timeline`, CLI
`mushi fixes merge` / `mushi fixes review`, `webhooks-github-indexer`
(`pull_request.synchronize`), `POST /v1/admin/projects/:pid/pull-requests/:owner/:repo/:number/merge`,
`apps/admin/src/components/fixes/MergeFixPreflight.tsx`; builds on
[0013](0013-cloud-coding-agents-run-through-edge-adapters.md) and
[0028](0028-spend-down-expiring-agent-credits.md).

## Context

Spend-down (ADR 0028) sends dozens of reports a day to Cursor Cloud, running
Grok 4.7 xhigh, and every run opens a pull request. Nothing graded those
patches: `judge-batch` grades triage classification, not code. On 2026-10-20
a human-run Claude review of about 45 of the Grok PRs found roughly 65–70%
mergeable as-is. The rest included a blank page caused by a chunk-miss reload
guard, a PR that removed a "resume lesson" feature and ignored the learner's
level, use of React private hooks, dead code and design-guardrail CI failures,
an app-wide image rewrite with no screenshots, a product decision taken
unilaterally, and four PRs with red CI. The owner asked for "a proper eval
with Opus 5.5". The merge button in the console, `merge_fix` and
`mushi fixes merge` would merge any of them.

## Decision

- **What gets reviewed.** Every pull request a cloud agent (`cursor_cloud`,
  `github_cloud_agent`) opens is queued for review when
  `applyCloudAgentOutcome` accepts it as a fix. That function is the one path
  shared by `cursor-webhook`, `agent-status-poll` and the GitHub indexer, so
  each PR is queued once. A PR that only adds notes, or a run that ends
  without a PR, is not queued. A push to a reviewed PR
  (`pull_request.synchronize`) queues a review of the new head, 5 minutes
  later so a burst of pushes is reviewed once. Mushi's own in-edge fix agent
  is not reviewed automatically; any PR can be reviewed on request
  (`POST /v1/admin/fixes/:id/review`, `mushi fixes review`, the console's
  "Review with Opus"), by a non-viewer, at most 3 times an hour per fix, and
  not while a review is queued or running. Re-running a hold on the PR's
  current head, read live from GitHub (never from `fix_attempts.commit_sha`,
  a cache), needs a console session (an API key gets 403
  `RERUN_NEEDS_CONSOLE`), so a key cannot re-roll a hold until it flips.
- **Who reviews it.** Claude Opus 5.5 (`ANTHROPIC_OPUS_LATEST`), at effort
  `medium` (the model's default), with structured output, through
  `claude-messages.ts`, inside the 150 s edge wall clock the repo assumes:
  each call aborts at 100 s with an 8k-token cap (thinking included), and its
  usage is recorded as soon as it returns. It runs on the
  project's own Anthropic key, or its organization's shared one (ADR 0023),
  never the platform key: an unbilled Opus call per agent PR is not a cost
  Mushi absorbs. With no such key the review is skipped and the reason
  stored. The monthly AI budget applies.
- **What it reads.** The report (summary, description, repro steps, Mushi's
  diagnosis), the PR title and description, CI on the head commit as Mushi
  last saw it, and the diff. The diff budget is about 100,000 characters.
  Over budget, every file stays in the list and patches fill the budget
  smallest first, so a one-line change to an auth check is never crowded out
  by a large rewrite; the first patch that no longer fits is cut. The prompt
  says what was left out. Lock files (by exact name) are the only changes
  skipped outright. Build output directories at the repository root
  (`dist/`, `build/`, `vendor/`, …) are listed by name only, but an unshown
  source-like file there (`.go`, `.php`, `.js`, …) still holds the review;
  a `build/` or `vendor/` folder deeper in the tree is reviewed like any
  source. `.mdx` counts as source.
- **Untrusted input.** The report and the PR are data, wrapped in tagged
  blocks whose closing tags are fenced. Report text goes through
  `sanitizeForLLM`. The diff does not: rewriting code would hide what a
  reviewer must see. Invisible and bidi code points in the diff are shown as
  `[U+XXXX]`, and the prompt tells the model that an instruction found
  inside the diff is a security finding.
- **The verdict.** The verdict is `merge`, `fix_first` or `hold`, with
  `fixes_report`, `risk`, `findings[]` (blocker / major / minor),
  `scope_creep`, `removes_behavior[]`, `needs_human_decision` and `summary`.
  Fixed rules can only raise the model's verdict, so it cannot contradict its
  own fields:
  - **hold** when the diff does not fix the report, a finding is a blocker,
    a decision needs the owner, a source file's change was not shown in
    full (left out for size, cut, or sent by GitHub with no patch), or
    GitHub listed only part of the changed files;
  - **at least fix first** when CI failed, the diff removes behaviour, strays
    from the report, has a major finding or high risk, or any other part
    (an image, a cut file list) was not shown.
- **Where it goes.** The review is stored in `fix_reviews` (one row per
  attempt) with the reviewed head SHA, model, tokens, cost and timestamps.
  Project members can read it and only the service role writes it. Each run
  claims the row with a fresh `run_id` and every later write of that run is
  guarded on it, so a run a push or a re-run superseded stores nothing. The
  review adds a `reviewed` event to the fix timeline, posts one PR comment
  that a re-review edits in place (verdict and findings, never the summary or
  report text: a PR can be public, the report is not, so the comment links to
  the report in the console), and is returned by the fix timeline
  (`get_fix_timeline`) with its model-written fields marked untrusted.
- **A passing verdict readies the PR.** Host repos may skip CI on draft PRs
  (glot.it did on 2026-10-20, after 131 agent-PR runs queued on one runner).
  A `merge` or `fix_first` verdict marks the PR ready for review, which runs
  CI; a `hold` leaves it a draft. A failure to ready only logs: the verdict
  gates merges either way.
- **One spelling per PR.** Mushi stores PR URLs only as
  `https://github.com/<owner>/<repo>/pull/<n>`, owner and repo lowercased, no
  trailing slash, query or fragment (`canonicalPrUrl`; owner and repo
  limited to GitHub's `[A-Za-z0-9._-]`, never `.`, `..` or a `.git` suffix),
  wherever one is accepted: `PATCH /v1/admin/fixes/:id` (`submit_fix_result`),
  the UX-run snapshot (whose number must match the URL), the cloud-agent
  completion path and the PR `fix-worker` opens itself. Anything else is a 400. A trailing slash used to dodge
  `uq_fix_attempts_pr_url` and attach a second attempt, in another project,
  to a PR that already had a review.
- **The merge gate.** Every merge Mushi makes on request goes through one
  helper, `_shared/gated-merge.ts` `gatedMergePullRequest`: the fix merge
  (`POST /v1/admin/fixes/:id/merge`: the console's merge dialog, `merge_fix`,
  `mushi fixes merge`), the console's generic PR merge, the UX-run merge
  (whose PR URL comes from an API-key snapshot) and the SDK-upgrade merge. A
  test fails if any other file calls GitHub's merge. The helper:
  - always reads the PR from GitHub and keys on the repo GitHub names now
    (`base.repo.id` and `base.repo.full_name`), never on the URL's spelling:
    GitHub answers a renamed repo under its old name too;
  - refuses a PR whose repo is not one of the project's repos (403
    `REPO_NOT_IN_PROJECT`), or whose old name is connected but not its
    current one (409 `REPO_RENAMED`: update the connected repo);
  - finds every review of the PR by its identity across ALL projects:
    `fix_reviews.repo_id` (GitHub's repo id, which survives a rename) or
    `fix_reviews.repo` (lowercased owner/name), each with `pr_number`, all
    written only by the service role; plus the reviews of this project's
    attempts that name it. A caller cannot unlink a held fix, and a second project
    cannot merge around another project's hold; `PATCH /v1/admin/fixes/:id`
    also refuses to change `pr_url` once a PR is attached, and refuses any
    API-key write of `commit_sha` after that;
  - reads the latest COMPLETED verdict of each, and the PR's head now:
  - a `hold` is a 409 `REVIEW_HOLD`, also while a re-review is queued or
    running, after a re-run was skipped or failed, and when the PR has new
    commits since (a stale hold blocks until a review of the new head
    completes). A re-run never clears a verdict;
  - only a person overrides: `override: true` with an `overrideReason`, from a
    signed-in console session (`authMethod: jwt`) of a non-viewer. An API key
    (the CLI, MCP, CI) gets 403 `OVERRIDE_NEEDS_CONSOLE`; MCP `merge_fix` has
    no override parameter at all. The override and its reason go to the audit
    log. The 409 message never quotes the review;
  - while a review is pending (a fix's first review, or after a non-hold
    verdict a review of a newer commit, queued or running), an API key gets
    409 `REVIEW_PENDING`; a console user merges after confirming
    (`confirmPendingReview`, audited);
  - `fix_first` and `merge` pass; a verdict about an older commit is "stale"
    and counts as not reviewed; a PR with no review, or one skipped (no key,
    turned off) or failed, merges as today;
  - GitHub is asked to merge only the head SHA the gate saw (`sha`), so new
    commits between the check and the merge are a 409 `HEAD_MOVED`;
  - a review read that fails is a 503 (never merge on an unknown verdict),
    except before the migration, when the table does not exist (42P01 /
    PGRST205) and the PR merges as not reviewed.
  Spend-down and auto-fix never merge, so they are unchanged.
- **The switch.** `project_settings.agent_pr_review_enabled` is on by default
  and only an owner or admin can change it.

## Rejected

- **Gating on the model alone, without fixed rules.** In the human review, the
  costly misses were self-contradicting answers ("looks good" next to a removed
  feature). The rules make the stored verdict agree with its own findings and
  cost nothing.
- **Blocking `fix_first` too.** Most fix-first PRs are mergeable after a
  look, and a gate people override by habit protects nothing. Only hold
  blocks.
- **Falling back to the platform Anthropic key, or to OpenAI.** The platform
  key would bill the owner for every tenant's agent PRs. A cross-vendor
  fallback would weaken the independent second opinion the gate exists for.
  A skipped review is visible and honest.
- **Reviewing inside `agent-status-poll` or `cursor-webhook`.** An Opus review
  of a large diff takes minutes, so it would hold up polling and run past the
  webhook's response window. A queue drained by its own function, three
  reviews per tick, keeps both fast.
- **Running the diff through `sanitizeForLLM`.** It collapses whitespace,
  decodes base64 and deletes HTML comments, which corrupts code and hides
  hidden-instruction attacks from the reviewer.
- **A per-project review model setting.** Opus 5.5 is the point of the gate.
  The setting is deferred (BL-095) until someone asks.
- **Clearing the verdict on a re-run.** It let anyone who could press
  "Re-run review" turn a hold into "not reviewed" and merge in the same
  minute. The verdict now changes only when a new review completes.
- **Overrides from an API key, the CLI or MCP.** An override is a person
  accepting a risk the reviewer named; an agent holding an `mcp:write` key
  must not be able to take it. Overrides need a console session and a reason.
- **Effort `high` with a 32k-token cap.** It does not finish inside the edge
  wall clock on a large diff, so most of the extra thinking would be cut off
  and billed (about $0.76 a try at the cap). `medium` with an 8k cap fits.

## Consequences

- Cost on the project's key, at Opus 5.5's $4 / $20 per MTok (Claude API model
  table, cached 2026-10-06), thinking counted as output: a typical review
  (5k–15k input, 2k–6k output) is about $0.05–0.18. The worst case per try is
  about $0.30 (the 100k-character diff cap is ~35k input tokens = $0.14, plus
  the 8k output cap = $0.16), and a review can take 3 tries, so about $0.90 at
  worst. A push re-reviews the PR, so an agent that pushes many times costs a
  review per settled push (pushes within 5 minutes collapse into one).
  Since the 2026-12-09 amendment a re-review usually reads only the new
  commits, an unchanged head is never reviewed twice, and automatic reviews
  stop after 3 per PR until a person asks.
  Reviewing the 45 spend-down PRs would cost about $3–10.
- A held PR can still be merged on GitHub directly. The gate stops Mushi's own
  merge paths, which are the ones spend-down users press.
- A hold on a PR that then gets new commits keeps blocking until the review
  of the new head completes (about 10–20 minutes): a deliberate delay, so an
  agent cannot push its way past a hold.

## Amendment (2026-12-07): scope creep alone is a person's decision

Scope creep raised a "merge" verdict to "fix first". In the 30 days to 2026-12-07, on the owner's apps,
it was the only objection in 4 of 991 reviews, and none of the 4 warnings was worth stopping a merge:
two were wrong (keys every language needs, the same error on sibling paths), one was the same
vulnerable package elsewhere in the repository, and one was partly right. "Decide for me" closed
three of those pull requests and started the fixes again.

- When scope creep is the only objection, the verdict stays "fix first", so nothing merges by itself,
  and the review's `needs_human_decision` names the files: "It also changes a.ts and b.ts, which the
  report did not ask for. Merge it, or ask for changes." A file the model names is kept only when the
  pull request changes it; with none left, the note says it could not name one. "Fix first" with a
  decision happens nowhere else, so the pair is the signal.
- `_shared/scope-decision.ts` (`scopeIsOnlyObjection`) is read by both follow-up gates (no paid run),
  "Decide for me" (no close, no redo), the merge queue and release train, the quality gate, the bug's
  status ("Needs you", one line, one action), the pipeline page and the pull request comment
  ("A person decides").
- Any other objection keeps today's rules, scope creep included.
- The model now returns `scope_files`, and the prompt names three patterns that are in scope: keys a
  repository's own check requires in every language, the same vulnerable package pinned elsewhere,
  and the same error handled in its sibling cases.

## Amendment (2026-12-09): re-reviews read what changed

Serves promise: N6 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))

PR review is Mushi Mushi's AI cost centre: about $25 in 30 days against $0.56 for classification
(ADR 0133). Every push sent the whole report, the whole PR description and the whole diff again, and
a re-run on an unchanged head paid for the same answer twice. Report 156e1414, a small UI fix, got
three full reviews (about 35k tokens). On 2026-12-09 a hold also stayed on an old commit after "Ask
for changes" pushed. The live cause was not confirmed from data; the code had two paths that could
leave a verdict on an old commit: `fix_attempts.commit_sha` (the head the console compares a verdict
with) moved only on GitHub's webhook, and a run could read GitHub's head before it showed a fresh
push, store the old head, and leave nothing queued for the new one.

The verdict, its rules (`normalizeReview`), the model and its effort are unchanged. What a run reads:

- **Reused.** The same head with the same CI verdict (failed or not) is never reviewed twice. "Re-run
  review" on it returns the stored review (`reused: true`, free, before the rate limit). A person can
  still ask for a new one ("Review it again anyway", `{ "force": true }`).
- **Carried.** New commits that change none of the PR's own files (the base branch merged in) keep the
  verdict for the new head, with an event that says so, unless CI's verdict changed.
- **Incremental.** A later head reads the commits since the reviewed head (GitHub's compare, kept to
  the PR's own files), the PR's whole file list, the earlier review's findings to check off, and the
  report's summary and diagnosis only. Earlier blocker and major findings on files the new commits did
  not touch are kept in code, so a push to one file cannot clear a finding in another. The earlier
  review goes in a `pipeline_output` fence: it is model output written from untrusted input.
- **Full.** The first review; a person's forced review; a combined fix; an earlier review that was cut,
  said hold, or found the diff does not fix the report; a history GitHub cannot compare (force-push,
  rebase, a cut list); files the new commits took out of the PR; and new commits that change more than
  half the PR's changed lines. A full re-review after a review that found the fix sends the report's
  summary and diagnosis, not its description, steps or suggested fix. A first review caps the
  description at 1,500 characters, the steps at 1,500, the suggested fix at 1,200 and the PR
  description at 2,500 (they were 4,000, 3,000, 2,000 and 6,000).
- **Round cap.** After 3 automatic model reviews of a PR an automatic run is skipped (`round_cap`) and
  the console says: "Mushi Mushi reviewed this pull request 3 times on its own, which is the limit.
  Press Re-run review to have the newest commits reviewed." A person's request (Re-run review, Ask for
  changes) is never capped. Reused and carried runs cost nothing and do not count. The last verdict
  stays, so a hold still blocks; a merge on an older commit still does not merge (ADR 0088).
- **The newest head.** Whoever pushes (Ask for changes, a review follow-up, a local worker, the merge
  queue) records the new head in `fix_attempts.commit_sha`. When GitHub does not show that head yet,
  the review's first try waits 2 minutes instead of reviewing the old one. After a review the head is
  read again; a head that moved during the review is queued for review.
- **Cost on the row.** `fix_reviews` keeps the latest run's tokens and cost as before and now also
  `total_input_tokens`, `total_output_tokens`, `total_cost_usd` and `auto_rounds` per PR (migration
  `20261215171500_fix_review_rounds.sql`; without it the worker runs with no cap, no reuse and no
  totals). `diff_stats.mode` says whether a run was full, incremental or carried, and `promptChars`
  how much it sent.

On the 2026-12-09 test fixture (a two-file UI fix with a long report and PR description) a first
review's user prompt is 14,153 characters (about 21,000 before the caps) and a re-review's 4,485.

Not done: a cheap pre-check of the diff against a report's acceptance criteria. Reports have no
acceptance-criteria field, so there is nothing for it to check yet.

## Addendum 2026-12-10: one automatic-work budget per report (review r3 P1-2, P1-3)

Decided by the lead (Claude) on the owner's delegation; not yet accepted by the owner. Pattern: the
SRE retry budget (https://sre.google/sre-book/handling-overload/).

Beside the per-PR cap (`REVIEW_AUTO_ROUND_CAP = 3`), each report has one budget for automatic work
across every path: at most 2 fix attempts and 6 AI review runs since the report's last reopen (all
time if never reopened), counted with a person's own (`_shared/report-auto-budget.ts`). When an
automatic path meets a spent budget it stops, stores the stop on the report
(`custom_metadata.auto_paused`) and the bug goes to a person with the reason and the counts; a
person's Start a fix, Ask for changes and Re-run review still run. A reopen clears the stop and
starts a new budget, because a reopen brings new evidence. Decide for me's
`MAX_PR_ATTEMPTS_PER_REPORT` is this budget (was 3 PRs).

The review answers `possibly_already_fixed` in its own field, with its evidence; it never changes
the verdict, but no new fix starts on its own: the report's approved acceptance check runs against
production, and otherwise a person checks. A person's request (the note sent with Start a fix, or an
Ask for changes) reaches the review as the intended goal, fenced as untrusted data, so a fix a
person steered is judged against what they asked, not only the original report.

## Amendment (2026-12-15): the review can run on Cursor credit

Serves promise: N4 and N6 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))

On apps with the release flag `fix_role_router` (ADR [0140](0140-an-optimiser-picks-the-model-that-plans-writes-and-reviews-each-fix.md)),
a read-only Cursor agent reviews the pull request first, on Cursor credit, before the review on the
app's own AI key.

- **The model** is the role router's pick for review: never of the writer's family, chosen by our
  reviews' agreement with what happened and the published review benchmark, priced against what the
  account's credit is worth before its reset. An app can fix it (`fix_review_model`).
- **The same review.** The agent checks out the pull request's head (it opens no pull request and
  never pushes to the branch, so no `synchronize` re-queues the review), reads the same instructions
  and input the API review reads, and answers with the same verdict object. That object goes through
  `normalizeReview`, the PR comment, the timeline and the merge gate unchanged. The reviewer is named
  by its family ("Gemini review: hold").
- **It spans ticks.** While the agent works, the review row goes back to the queue every 4 minutes
  without counting a try. The app's safety stops are asked before a reviewer starts.
- **Never unreviewed.** If the agent cannot start, fails, answers without a valid verdict, opens a
  pull request, or takes 30 minutes, the API review answers in the same tick, as before this
  amendment. `fix_reviews.review_path` records `cursor`, `api` or `api_fallback`; `cursor_review`
  records the run, why it fell back, and whether the fallback reviewer shares the writer's family
  (an app whose only AI key is OpenAI cannot avoid it when GPT wrote the fix: it is recorded, not
  hidden).
- A Cursor review spends no AI budget and records no AI usage; its cost is the router's decision row.

## Amended 2026-12-17: two automatic reviews, three on a low-risk fix

An automatic review is skipped (`round_cap`) after two reviews of a pull request, not three. A
low-risk fix gets a third, because its changes are the agent's work (D31).

- **Why:** of 95 first reviews, 14 said merge; of 45 second, 11; of 40 third and later, 2
  (pull requests of nine apps, to 2026-12-17).
- **What happens then:** a low-risk fix never lands on the owner's list. "Decide for me", where it is
  on, closes it six hours later and puts the bug back in line, at most two fixes per bug. Medium, high
  and unknown risk wait for a person: Re-run review, merge or close. Before this, a pull request
  whose reviews were used up waited with no end.
- **No change nobody checks:** review changes (ADR 0032) are skipped with `no_review_left` once no
  automatic review is left to read them. A check that also fails on the base branch, or that the test
  machine stopped, is not such a change: the queue updates the branch and CI runs again, as before.
- A person's Re-run review and Ask for changes stay uncapped.

## Amended 2026-12-22 (Proposed): the review reads the code around the diff

The API review saw only the changed lines. In a blind check of 20 past fixes it called three "not
proven" that did not fix the bug, and missed that four bugs were already fixed on the base branch.
Its own notes asked the developer to open a file it could have been given. The Cursor review can read
the repository, but its instructions said so in one sentence.

- **Files for the API review.** `_shared/review-files.ts` adds a fourth fenced block, `mushi-data`:
  the files the report or its diagnosis names, read on the base branch as it is now; the changed files
  at the head; and the local modules the changed lines use. At most 60,000 characters; a long file is
  cut to excerpts around the change. It is built only when the API review is about to answer.
- **Missing is not the same as unread.** A file is called absent only when GitHub's complete file tree
  does not list it. A failed or cut read is listed as "not shown" and proves nothing.
- **Same permission as the diagnosis.** Only for an app that lets Mushi read its code
  (`codebase_index_enabled`). Env files are never asked for, and a file with a secret in it is
  withheld.
- **One set of evidence rules** for both reviewers (`REVIEW_EVIDENCE_RULES`): follow the reported case
  through the code before and after the change, look up what a file can answer, and call a change to
  another control or screen a "no". `fixes_report` is true only when the review can point to where the
  problem stops, so a sensible change that nothing ties to the report is now held more often.
- **"Already fixed before it"** is an answer of its own beside yes, partly, not proven and no. It uses
  the existing `possibly_already_fixed` field and changes no verdict.
- **Cost:** about 70% more per API review on those 20 ($4.18 against $2.46 at list price). That path cost
  $2.61 to $7.63 a week in the five weeks before this, and answered 9 reviews in the last one.
- **Checked once on 20 other past fixes**, with the code frozen first and two graders' answers fixed before
  the review's answers were read (17 cases where both graders agree). It was seriously wrong on 3 of them (a
  "yes" or "not proven" on a fix that does not work, a "no" on one that does or on a bug already fixed, a
  merge on one that does not work). So was the review before this, so that count shows no gain. The
  difference: it told nobody to merge a fix that does not work; the old one did so twice. One fix that both
  graders called partial got "merge" from it and "hold" from the old one.
- **What that does not show:** all runs used Claude Opus 5.5, while production reviews run on Cursor or the
  app's own key. The first 20 finished reviews after the release are graded the same way before anyone calls
  this better.
