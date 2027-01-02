<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0139. A bug reads Confirmed only at E4; below it, Live. Fix first follows the breakdown

Status: Accepted (2026-12-09). The owner's north-star review (items P0-2 and P1-6) found the console
saying "Fixed" below the evidence ADR 0133 requires, and Fix first ordering by severity. The lead
decided the details on the owner's delegation. Amends ADR
[0133](0133-every-judgement-shows-likelihood-evidence-and-action-apart.md) (defines E4 for kinds with
no stop signal and replaces the word "Fixed" with "Confirmed"). Leaves ADR
[0118](0118-one-status-vocabulary-and-a-comprehension-guard.md)'s four words unchanged: they cover
checks, not bug states. Keeps ADR [0119](0119-shipped-is-what-the-customer-got-merged-is-the-attempts-own-pr.md)'s
Merged, Shipped and Live. Replaces the "worst severity first" order of Bugs' Fix first (fresh-eyes
sweep 2026-11-18).
Date: 2026-12-09
Serves promise: N4 (displays agree with each other and with reality), ADR [0131](0131-the-experience-promise-and-seven-promises.md)

## Context

- Report 156e1414's headline and its "Why Mushi Mushi thinks this" both read **Fixed**, while its
  evidence was E2 ("Two kinds of evidence agree"). The words came from console tables: the status
  `fixed` printed "Fixed", and the diagnosis verdict printed "Fixed" for any merged attempt.
- The Bugs tabs read **Fixed 296 / Verified 5**. "Fixed" there counted every report closed as
  fixed, including fixes merged but never seen in production.
- ADR 0133 says "Fixed" only at E4, and E4 is "a deploy reached production and the signal
  stopped". Nothing set E4 (`evidenceLevel` was never called with `liveConfirmed`). Kinds with no
  stop signal (`lang`, `void`, `body`, `hab`, most `exp`) could never reach it, so the rule could
  never be met for them, and the console said "Fixed" anyway.
- Fix first ranked by severity, then people reached. Severity is a guess about the code. A display
  that lies (`mis`) or a lost or doubled payment ranked below a "High" with no breakdown. The Low
  tile said "Visual nits or confusion", yet confusion is `lang`, `void` or `exp`, which are not low
  by default.

## Decision

1. **E4 has four routes** (`liveConfirmation`, `packages/server/supabase/functions/_shared/assessment.ts`):

   | Route | When | Applies to |
   |---|---|---|
   | person | report status `verified`: the reporter tapped "it works" in the app (`mushi_apply_reporter_feedback`), or someone on the team set it | every kind |
   | check | status `verified` by a re-run of the check that found it (`resolution.kind` `ai_rescan` or `ai_probe`) | check findings |
   | acceptance | a QA story made from the report (`qa_stories.origin_report_id`), run by a cloud runner (`browserbase`, `firecrawl_actions`) against a deployed http(s) address, never localhost or a dev host, passed after the fix's first production deploy (`live_at`, `fix-live.ts`), and no run failed after that pass. A `local` story runs on someone's machine against any address and does not count. A check made at triage from the report's acceptance criteria counts only when a person approved it and its first result (the first passed or failed cloud run after its script last changed) was a failure before `live_at` (D20); its failures always count against the fix | every kind |
   | signal | the report has linked Sentry issues and Sentry has not seen any of them since the fix went live, for 72 hours (the regression watch of ADR 0116). An issue with no `last_seen_at` is not quiet | kinds with a stop signal |

   - Without `live_at`, only `verified` proves it. A check that passed before the fix was live
     proves nothing about the fix.
   - A reopen after the fix went live (`reopened_at`) beats every automatic route.
   - So does any "not fixed" from a reporter (`regression_count` above 0). The reply keeps the
     first `reopened_at` and has no time of its own, so it cannot be compared with the deploy.
     It fails closed: only a person can confirm such a report.
   - A kind with no stop signal never reaches E4 by waiting. Only a person or an acceptance check
     can confirm it.
   - The bug page computes the routes on every read (GET `/v1/admin/reports/:id` returns
     `live_confirmation`). The console's evidence ladder shows E4 for it, or for a `verified`
     status.

2. **Words.** The console never says "Fixed" about a report.
   - **Live:** the fix is done and nobody has proved it works. On the bug's own chip (server
     `bug-state.ts`), Live still means a production deploy contains the fix. Before that the chip
     says Merged or Shipped (0119), and its line ends "Not confirmed yet."
   - **Confirmed:** E4. The chip's label is Confirmed, and its line names the route ("Its
     acceptance check passed in production after the fix went live.").
   - The status words come from one module, `apps/admin/src/lib/doneWords.ts`: `fixed`,
     `resolved` and `completed` read Live, and `verified` reads Confirmed.
   - The Bugs tabs read **Live N / Confirmed M**.
   - The diagnosis verdict, the deploy chip ("Live", "Merged — not live yet"), the status
     stepper, the workflow select and the filter labels read the same words.
   - Counts of attempts say Merged or Shipped (Fixes "Shipped by a Mushi fix").
   - A bug closed with no merged Mushi Mushi PR reads "Closed as done, not confirmed". The repair
     trail says "Closed by your team". The numbers that count the Live tab read "Live, all time"
     and "Live, last 30 days".
3. **A status tab is coarser than the chip.** `reports.status = 'fixed'` cannot tell merged from
   deployed. So the Live tab means "closed as fixed, not confirmed", and it says so on hover. The
   row's chip and the bug page give the exact state.
4. **The reporter's notice is its own surface.** "The bug you reported is fixed in the app. Tap to
   confirm it works for you." is sent only once the fix is Live (repair.md) and asks for the
   confirmation that makes E4. It stays as it is. In the console, its name reads "Fix is in the
   app".
5. **Fix first order** (`apps/admin/src/lib/fixFirst.ts`, `compareFixFirst`):
   1. Bugs a person ran into before machine findings (unchanged).
   2. The action gate, which tops the order with no other key needed:
      - **now**: `mis` ("Numbers don't agree"). A display that lies hides every other bug.
      - **next**: `reg` or `dup` whose stored breakdown harmed money or data
        (`experience.harmed`). Rare and costly beats frequent and cheap (confidence.md).
      - **default**: every other breakdown, and reports not diagnosed yet. Most reports have no
        breakdown yet (P0-1), so the undiagnosed sit here, never last.
      - **no impact**: `none`.
   3. People reached.
   4. Severity, shown beside the row for reference, breaks ties.
   5. Newest.

   A row in the now or next gate says why, with a mark and words ("◆ Numbers don't agree"). The
   Low tile reads "Visual nits — low urgency individually".

## Consequences

- No console string literal or JSX text holds a capital "Fixed" or 修正済み / 直りました, except
  three that are not a report's state, each listed with its reason.
  `apps/admin/src/lib/doneWords.test.ts` scans every console source file and fails on a new one.
  Lowercase "fixed" is also the status value and a column name, so the scan cannot read it.
  Instead, the label tests pin the words, and a server test runs every done outcome below E4
  and finds no "fixed" in its chip or line. Server and console unit tests pin the four E4 routes
  (`packages/server/src/__tests__/assessment.test.ts`) and the chip words
  (`packages/server/src/__tests__/bug-state.test.ts`).
- The bug page reads one more pair of small tables (`qa_stories`, `qa_story_runs`), and only for a
  bug closed as fixed whose fix went live.
- Owed, and recorded here rather than hidden:
  - Done 2026-12-09: fix-verifier writes `verified` with `resolution.kind` `acceptance` or `signal`
    through the page's own reads (`_shared/live-proof.ts`), with no "Thanks for confirming" notice
    and no points. Until the reporter confirms, their widget still reads it as fixed (Yes / Not yet),
    and their "it works" stamps `verified_at` and thanks them. The cross-app "My reports" RPC reads
    such a report as fixed too (migration `20261216110000_my_reports_auto_confirm_reads_fixed.sql`).
    No backfill is needed for the sweep: on 2026-12-09 every fix with a go-live date is inside its
    30-day window. Corrected 2027-01-02: `live_at` is recorded since 2026-12-02 and looked back 30
    days (`LIVE_LOOKBACK_DAYS`); 2026-11-11 is its earliest value, not the day it was first written.
    Fixes merged before that look-back have no go-live date, so they never confirm by themselves.
  - Signals with a stop signal other than Sentry (CloudWatch alarms, rage clicks) have no signal
    route yet (delegated decision D20).
  - Done 2026-12-09 (review r2 P2-A): an acceptance check is made from a report's criteria at
    triage, not at merge, because it must fail before the fix ships (`_shared/acceptance-check.ts`,
    migration `20261216123700_report_acceptance_checks.sql`; D20).
- With most reports undiagnosed, Fix first now orders them by people reached. A critical that
  reached one person can sit below a low that reached several. That is deliberate: severity is
  shown beside each row, and a diagnosed `mis` or money/data breakdown jumps ahead of both.

## Rejected

- **"Live (not confirmed)" in every tab and chip.** The chip already has one word. The hover and
  the bug line say "not confirmed", so each surface carries the rule once.
- **Counting an acceptance pass from before the deploy.** It shows that the check passes, not that
  the fix works in production.
- **E4 after a quiet period for kinds with no stop signal.** Silence from a page that cannot alarm
  is not evidence. It is the "zero, not measured" case of confidence.md.
- **Keeping severity as the first key.** It ranks what a model or a person guessed about the code,
  not what the person lost (owner review, P1-6).

**Addendum 2026-12-09 night (review r2 P1-B).** "Undiagnosed" in Fix first includes a first read of
any code (`experience.source = stage1`): it is shown, marked as a first read in the Bugs list, but
moves no bug up or down. First reads agreed with the four-model consensus at κ 0.52 on the backfill
path that wrote 98% of them (validation.md). Stage 2 checks every first read of `mis`, `reg` or `dup`
whatever Stage 1's confidence; that check does not count toward the app's diagnoses, spend cap or
bill (usage row marked shadow, reason `first_read_check`), and on an app's own AI key it runs only
within its quota. Revisit when stored first reads are mostly live-path (κ 0.69–0.72).

## Addendum 2026-12-10: a reopened bug has one state (review r3 P1-1)

Decided by the lead (Claude) on the owner's delegation; not yet accepted by the owner.

A fix that shipped before the report's last reopen (`reports.reopened_at`), or whose regression was
recorded (`fix_attempts.regressed_at`), is history, not the bug's fix. Live, Confirmed, the dispatch
guard, E4's live time and the reporter's status read this from the timestamps, never from
`status = 'reopened'` alone, because the status moves on when a new fix starts
(`_shared/fix-report-truth.ts` `isFixUndone`). A reopened bug reads Came back (Reopened until ADR 0176), with a
new fix under way or none; the earlier fix shows as "Shipped in #N on <day>, then reopened", and the reporter sees
"Looking into it again". A fold note describes only the PR it names (`from_pr_number`).

## Addendum 2026-12-23: only a person sets `verified` by hand

Decided by the lead (Claude); not yet accepted by the owner. An API key (the CLI, MCP, CI) can no longer set `verified` on a report (403 `PERSON_ONLY`), and neither can an AI agent's own console account (403 `AGENT_ACCOUNT`); a person in the console or the reporter can, as do Mushi Mushi's own checks above, and a status changed on the bug page is in the audit log.

## Amendment 2026-12-24: which branch ships

A deploy workflow run can prove a fix live when it ran on `main`, on `master`, or on the repo's own
default branch, whatever its name (`_shared/release-branch.ts`). Before, an app that ships from
another branch never had a fix seen live. The same rule reads the commit of a phone update and the
failed deploys on Releases. A default branch where work is gathered first (`develop`, `staging` and
the like) does not count: its deploys go to a test environment in most repos, and "live" said too
early is worse than not said. Such an app is seen through `main` or `master`, or through the deploy
targets in its recipe.

## Amendment 2027-01-02: silence counts only if somebody used the app

Owner yes, 2027-01-02. The signal route now also needs a visit to the app that began after the fix
went live. An app nobody opened is as quiet as a repaired one.

- The visit is the first row in `end_user_sessions` with `started_at` at or after the go-live and
  `is_bot` false. A visit that began before the deploy may still run the old version and does not
  count. The bug is confirmed at the later of "72 hours after the go-live" and that visit.
- No visit, or a failed read: the bug stays Live. The same holds for an app that sends no visits;
  a person or an acceptance check confirms its bugs.
- In the 60 days before the change, 17 bugs were confirmed by silence. 15 had such a visit within
  the 72 hours and 2 had none at all.
- Bugs that are already `verified` stay so. The other routes are unchanged. No setting, no table.
