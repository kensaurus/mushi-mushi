# 0111. Fix selected findings together, in one pull request

Status: Accepted (2026-12-04). The owner delegated decisions to the lead and its agents on 2026-12-04 ("proceed and decide and approve all for me"), and asked for "fix everything at once" from the console.
Date: 2026-12-04

Related: ADR [0048](0048-local-workers.md) (local workers, claims and leases), ADR [0075](0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md) §6 (one PR per bug), ADR [0088](0088-every-merge-path-same-gates-and-a-person-approves-agent-merges.md) (a key asks, a person approves), ADR [0095](0095-security-check-for-supabase-apps.md) (Security page), ADR [0104](0104-closing-a-report-stops-its-fix-and-carries-evidence.md) (closing stops a fix).

Code: migration `20261204700000_fix_together.sql`; `_shared/fix-together.ts` (plan, skip reasons, split, combined packet, the edge model's numbered report); `_shared/fix-together-fanout.ts` (children, per-report moves, child attempts for a local claim); `_shared/fix-merge.ts` (`finalizeFixMerge` and `finalizeFixClosedUnmerged` fan out); `api/routes/fix-together.ts` (served by `api-more`); `api/routes/work.ts` (combined claims); `fix-worker/index.ts` (combined cloud dispatch); `_shared/fix-agent-contract.ts` and its CLI copy (`alsoReports`); CLI `commands/work.ts`, `worker/daemon.ts`. Console: `lib/fixTogether.ts`, `components/reports/FixTogetherButton.tsx`, `pages/ReportsPage.tsx`, `pages/SecurityPage.tsx`. Tests: `fix-together-migration.runtime.test.ts`, `fix-together.test.ts`, `fix-together-fanout.test.ts`, `fix-together-attach.test.ts`, `fix-together-route.test.ts`, `work-routes.test.ts`, CLI `work-combined.test.ts`, console `FixTogetherButton.test.tsx`, `SecurityPage.test.tsx`.

## Context

A person who ticks five findings on Bugs or Security wants them fixed at once and shipped as one change. Mushi made one pull request per report: five PRs, five reviews, five merges, and the person folded them into a batch PR by hand. `fix_attempts.report_id` names one report, and both fix paths (the cloud fix-worker and a local worker's claim) built a fix packet for one report.

Every per-report reader reads that report's attempts: the report page, `bug_state`, the fix truth, the Fixes queue, the fixing sweep, the release sweep, CI sync. A model where one attempt names several reports would have meant changing all of them.

## Decision

1. **One attempt per report stays the rule.** A combined fix has a **lead** attempt (the first selected report's), which owns the pull request, and a **child** attempt for every other report, with `fix_attempts.combined_into` pointing at the lead. Every per-report reader keeps working unchanged.
2. **The database keeps a child equal to its lead.** Triggers copy the lead's run and PR state onto each child when the child is made and after every write to the lead, whoever writes it: fix-worker, a cloud agent's webhook, CI sync, the merge queue, the release check. The state copied is status, branch, PR URL, number and state, commit, CI, merged, shipped via, reverted and live. A child never gets the lead's vendor run ids or token counts, so cost and vendor polling count once. A child whose report was closed meanwhile is `cancelled` and no longer copied. A child must name a lead (never another child), in the same app, for another report.
3. **The lead alone owns the pull request.** `uq_fix_attempts_pr_url` now covers lead rows only, because children carry the same URL. Lookups by pull request, branch or commit read leads only. So do the PR sweeps: review, merge decision, vendor poll, live check, release check and CI sync. Counts of PRs opened read leads only. "PRs merged" stays per report, because each report was fixed.
4. **What belongs to a report fans out in code, from the choke points.**
   - `finalizeFixMerge` and `finalizeFixClosedUnmerged` run once for the lead and once per child, each on its own. That covers the report status, the reporter's notice, plugin events, Sentry resolve-back, the security re-test and `fixes_succeeded`.
   - A child that throws is logged and the others still run. The fixing sweep heals the one left behind, because it reads the child's copied state like any attempt.
   - A combined PR closed because it was folded into a batch holds every report behind the batch. GitHub is asked once.
   - When the PR opens, each report moves to Fixing with its link: in fix-worker, in a cloud agent's outcome, and on a local worker's PATCH.
5. **Reports are taken when they are combined, not when the PR opens.**
   - Cloud: the fix-worker makes the child attempts right after the lead's. A single "Fix it" on a report inside a running combined dispatch answers `ALREADY_DISPATCHED`.
   - Local: the queue row carries `work_queue.combined_report_ids`. The claim makes a child claim per report (`work_claims.combined_into`), so `uq_work_claims_active_report` keeps every other lane and cloud fix off them. Child claims are renewed and ended with the lead. A machine failure requeues the fix whole, never a child alone. Other lanes' ranked lists skip reports inside a queued combined fix.
6. **Only a daemon that says it can runs a combined fix.** The CLI sends `takes: fix_together` (new `work_hosts_takes_check` value). An older daemon would fix only the lead and strand the others, so it is never offered one. The console shows such a lane as "update Mushi on that machine to use it", and the route answers `WORKER_TOO_OLD` with the command.
7. **One packet, one section per report, inside the budget.**
   - Cloud agents and local workers get a section per report, each with its own fenced diagnosis cut to its share. The task asks for every report in one PR, with one `Mushi report: <id>` line each.
   - The edge fix model reads one numbered report built from all of them; the lead's device evidence stays.
   - At most 6 reports go in one PR. More are split into the fewest PRs of near-equal size, and the result says so.
8. **One PR body line per report.** `fixPrBody` takes the other reports (`alsoReports`). The CLI copy stays byte-identical. The indexer, the fold check and the release check already read every `Mushi report:` line.
9. **A report inside an open combined PR is not fixed alone.**
   - "Fix it" on it answers `IN_COMBINED_FIX` with the PR number: close that PR first.
   - One report's own fix never reuses or closes a combined PR (`loadReportFixPrs` leaves combined PRs out).
   - Closing a child's report stops only its child claim. Closing the lead's report stops the combined run (ADR 0104), so the person sees the run stop.
10. **Console: one main action, then the result.**
    - Bugs: "Fix selected together" is the bulk bar's main button. It asks one thing: your worker lane, or Mushi cloud.
    - Security: the bulk bar's "Fix N together" and "Fix all" each make one request.
      The "AI and agents" part's "Fix all" does too (2026-12-05). It had sent one fix per finding, so three findings in one settings file opened three clashing pull requests.
    - The result says how many pull requests for how many findings, and where they run. It lists each finding: going in (which PR), skipped and why (already being fixed, closed, not fixable, no repo, another repo), or not started and why. Then it says what happens next.
    - The route is console-session only. A key asks for one fix at a time through approvals (ADR 0088). Each report that goes in writes one `fix.together_requested` audit row.
11. **Start over on an open PR (amended 2026-12-05; "Ask for changes" continues the PR since 2026-12-07, §12).** A PR that is close but wrong can be redone with what the person wants changed, without leaving the console (live: a combined Solo Boss MCP fix removed a tool the owner wanted kept, and §9 refused any redo while its PR was open).
    - `POST /v1/admin/projects/:id/fixes/redo { fixId, answer }`, console session only. A child's fix id means its whole combined fix: the same reports are fixed again, together.
    - It goes back to whoever made the PR: the lane of the lead report's latest claim, else Mushi cloud. The person may pick Mushi cloud instead. A lane whose CLI cannot pass the text on is refused with `WORKER_TOO_OLD`, never swapped for another agent.
    - Every check that could refuse the new fix (the lane, Diagnose only, safety stops, the GitHub token) runs while the PR is still open. Then the PR gets a comment that does not quote the person (the repository may be public) and is closed the usual way (`closeFixPullRequest`: merge queue, closed unmerged, a team note), which frees the reports for the redo.
    - The text is `person_answer` with `kind: 'changes'` and `replaces: <PR URL>`: in `dispatch_metadata` for Mushi cloud, in `work_queue.person_answer` for a lane. The claim keeps it in `work_claims.person_answer`, so an automatic requeue carries it back. Only a daemon that sends `takes: person_answer` is given such a row; other lanes' ranked lists skip the report. The daemon puts the server's section in the agent's prompt outside the bug report's fence, because a signed-in member wrote it.
    - Each report writes one `fix.changes_requested` audit row with the replaced PR's URL, never the text.
12. **Ask for changes continues the PR (2026-12-07, MB-007; `ask_continues_pr`, an operators' feature, ADR 0122: in ring 0 only the owner's own apps, because any admin can opt into ring 0).** People read "Ask for changes" as "the agent goes on", and lost a nearly right PR with its review when §11 closed it.
    - `POST /v1/admin/projects/:id/fixes/ask`, console session only. Nothing in it closes the PR. Start over (§11) is its own step in the dialog and says that it closes the PR.
    - The person picks who makes the changes: a new Cursor agent on the PR (`prUrl`, `workOnCurrentBranch`), their own worker (`takes: continue_pr`), or Mushi's fixer (one report only). On Cursor the account that paid for the fix is the first choice, and another one is never used without asking.
    - The text (at most 8,000 characters, refused when longer, never cut) lives only in `fix_change_requests`. Jobs, queue rows and claims carry the ask's id. It is erased with any report of the fix, unless the app has a legal hold.
    - The prompt holds the person's words whole and the AI review's earlier findings. Where they disagree, the person decides.
    - One agent per branch: an active ask blocks merges, auto-decide, review follow-ups and other fixes on every report of the fix, for at most 14 hours. Then it needs the person.
    - A Cursor run that ends in an error with no message and no push is tried once on the fallback model, at least 5 minutes later. Cursor can report a failure and push anyway (#1415), so if a commit arrived, no second agent starts and the person decides. The fallback is `project_settings.cursor_fallback_model`, else the team's last-round model. Every other end without a push needs the person, with the PR still open.
    - A branch that is gone, in a fork or in conflict with its base is refused, and the dialog offers Start over.
    - Open case (lead, 2026-12-07): a commit from the failed run that arrives after the 5-minute wait can overlap with the second run. Accepted on the owner's apps. Before the flag goes to everyone, the lead decides again whether to keep the retry, with the number of failed runs that pushed late and how late.

## Consequences

- Five findings make one PR, one review and one merge, and all five reports move together: merged means fixed, and closed without merging means back to open.
- A combined fix is all or nothing at merge time. A person who wants one report out closes the PR and fixes them again.
- A local combined fix needs the new CLI on the worker machine. Until it is updated, "Fix selected together" offers Mushi cloud.
- An agent's no-PR verdict on a combined run, such as "already fixed", is applied to the lead's report only. The others stay open with the run's reason on their attempt.
- Rejected:
  - One attempt naming several reports (`report_ids uuid[]`): every per-report reader would change.
  - Folding N single PRs into a batch after the fact: N agent runs, N reviews, and the fold is guessed from PR bodies.
  - Mirroring in code at each writer: one missed writer leaves a child stale. The trigger covers every writer.

## Amendment 2026-12-11: teammates can use the app's lanes

Lead, on the owner's delegation (to work through the check-found backlog in batched pull requests). A team member who may queue reports to an app's lanes (`writableLane` in `api/routes/work.ts`, now `mayQueueOnAppLanes` in `_shared/work-lanes.ts`: a non-viewer on the app's team) may send Fix selected together to any fix lane of the app, on any machine that is not revoked. Their own lane is preferred; a teammate's lane is chosen automatically only when they have none. Ask for changes and redo still use only the caller's own lanes. The queue row and the audit row name the person who sent it.

## Amendment 2026-12-30: on Cursor, one agent run per report

Owner, 2026-12-30 ("PROCEED", to the question whether each bug should get its own agent run, still in one pull request, with the numbers compared again after the next 20 combined fixes).

**Why.** One agent that got several reports fixed fewer of them. In pull requests the AI review read since 14 December: one report alone 83 of 104 fixed (80 %), 2 or 3 together 20 of 28 (71 %), 4 to 6 together 10 of 20 (50 %). The groups are small and "fixed" is the reviewer's word, so this is a reason to try, not a proof.

**What changed.** Points 7 and 8 above now hold for every fixer except Cursor's v1 API making a new pull request. There:

1. `fix-worker` makes the branch at the base commit and one prompt per report, each with its own code search, warnings and earlier tries. It starts the first agent on that branch (`startingRef` with `workOnCurrentBranch`, no pull request of its own).
2. `agent-status-poll` moves it on (`_shared/fix-per-bug-db.ts`; the rules are pure in `_shared/fix-per-bug.ts`). When a run ended it compares the branch with the commit before that run, then starts the next report's agent. The safety stops are asked before every start.
3. After the last run Mushi Mushi opens the pull request. Until then nothing else may close the fix (`per_bug_running`), so CI, the AI review and the merge rules see one finished pull request.
4. **A report whose run left no commit is taken out before the pull request opens.** Its attempt stands alone (`combined_into` null) and ends with its own reason, so "a combined fix is all or nothing" no longer marks an unfixed report fixed. When that report is the lead, the pull request's attempt moves to the first report that was fixed. A report closed meanwhile gets no agent and never owns the pull request.
5. The state is in `fix_attempts.fix_plan` (`per_bug`, then `per_bug_done`), so there is no migration. Every write names the revision it read, so two ticks never start two agents. Stop cancels the attempt between two runs too, whatever Cursor answers. Each run's agent id comes from the dispatch and the report's number, so a retried start finds the same agent.
6. The plan step (ADR 0140) does not run for these fixes. The writer's model is picked once and used for every run, and the account that pays stays the one that was picked or chosen. The router's record starts with the first run and ends with the fix, so its measured share covers all of them; it names the first agent.

**Cost.** Up to six agent runs instead of one, and the runs wait for each other: a run may take 60 minutes, and the poller looks every 5.

**Left alone.** A worker lane still fixes all reports in one run. No combined fix used one since 11 December, and changing it needs new claim rules and a new CLI. Decide it with the numbers below.

**How it is judged.** After 20 combined fixes with `one_run_per_bug`, run the query below and compare. It counts every report that was asked for, on both sides: a fix that opened no pull request, and a report left out of one, count as not fixed. Fixes a person stopped, and pull requests the AI review has not read, are left out. The figures before this change, read 2026-12-30:

| Reports together | Combined fixes counted | Reports asked for | Fixed | OK to merge |
|---|---|---|---|---|
| 2 or 3 | 13 (2 without a pull request) | 34 | 20 (59 %) | 0 |
| 4 to 6 | 7 (3 without a pull request) | 36 | 10 (28 %) | 0 |

```sql
with lead as (
  select f.id, f.pr_url, coalesce(f.fix_plan->>'status' = 'per_bug_done', false) as one_run_per_bug,
         case when f.fix_plan->>'status' = 'per_bug_done' then jsonb_array_length(f.fix_plan->'steps')
              else 1 + (select count(*) from fix_attempts c where c.combined_into = f.id) end as asked
  from fix_attempts f
  where f.combined_into is null and f.agent = 'cursor_cloud' and f.created_at >= '2026-12-14'
    and f.status in ('completed', 'failed')),
n as (
  select l.*, r.verdict,
         case when jsonb_typeof(r.members) = 'array' and jsonb_array_length(r.members) > 1
              then (select count(*) from jsonb_array_elements(r.members) m where m->>'outcome' = 'fixed')
              else coalesce(r.fixes_report, false)::int end as fixed
  from lead l left join lateral (
    select * from fix_reviews r where r.fix_attempt_id = l.id and r.status = 'completed'
    order by r.completed_at desc limit 1) r on true
  where l.asked > 1)
select one_run_per_bug, case when asked <= 3 then '2-3' else '4-6' end as size,
       count(*) filter (where pr_url is null) as no_pull_request,
       count(*) filter (where pr_url is not null and verdict is null) as not_reviewed,
       count(*) filter (where verdict is not null) as reviewed,
       sum(asked) filter (where pr_url is null or verdict is not null) as reports_asked,
       sum(fixed) as reports_fixed, count(*) filter (where verdict = 'merge') as ok_to_merge
from n group by 1, 2 order by 1, 2;
```

Tests: `fix-per-bug.test.ts`, `fix-together-migration.runtime.test.ts` (a report leaves, the lead changes, the merge reaches only the fixed ones), `agent-adapters.test.ts`.
