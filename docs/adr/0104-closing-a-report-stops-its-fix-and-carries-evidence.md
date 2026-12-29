# 0104. Closing a report stops its running fix and carries its evidence

Status: Accepted (2026-12-04). The owner delegated decisions to the lead and its agents on 2026-12-04 ("proceed and decide and approve all for me").
Date: 2026-12-04

Related: ADR [0048](0048-local-workers.md) (local workers, the claim lease and "Stop the run"), ADR [0082](0082-already-fixed-needs-proof.md) ("already fixed" needs proof; this ADR adds a person's check beside it, it does not change what closes a report on its own).

Code: `_shared/report-close-runs.ts` (`stopWorkOnClose`, `closeStopMessage`), `_shared/report-close-reasons.ts`, `_shared/report-verdict-filter.ts`, `_shared/verdict-commit-check.ts`, `api/routes/reports.ts` (PATCH `fixed_how`, bulk `close_fixed`, `verdict=already_fixed`, `POST /v1/admin/reports/:id/check-commit`, `active_run` on the report answer), `api/routes/work.ts` (`claimCandidates`). Console: `lib/closeReasons.ts`, `lib/closeResult.ts`, `lib/reportCodeLocation.ts`, `components/fixes/AgentVerdictChoices.tsx`, `components/reports/FixedHowField.tsx`, `components/reports/BulkBar.tsx`, `components/reports/ReportsFilterBar.tsx`, `components/report-detail/ReportTriageBar.tsx`, `pages/ReportsPage.tsx`. Tests: `report-close-stops-work.test.ts`, `verdict-commit-check.test.ts`, `report-false-alarm-close.test.ts`, `report-bulk-close-reason.test.ts`, `work-routes.test.ts`, and the console tests beside each file.

## Context

A walk of the live console on 2026-12-04, as an end user, found six gaps:

1. A worker lane claimed a fresh report. A person dismissed the report, and the coding agent kept running until someone found the run on Fix progress > Workers and pressed "Stop the run".
2. The close reasons had nothing for a test report. A tester's own SDK report could only close as "No reason". `false_alarm` existed, but only for reports Mushi's own checks filed.
3. "It is fixed: close" had nowhere to say how it was fixed. The evidence went into a separate team note afterwards, which is easy to forget.
4. An agent's "already fixed" verdict that named a commit stayed open under ADR 0082. The person then checked the commit outside Mushi.
5. Eleven such reports took eleven page visits and four clicks each. The Bugs list had no filter for them and no bulk "Close as fixed".
6. A scorecard cause that named the page and the fix read "This report has no stack trace or file to change". The same report also ran on a second lane seven minutes after the first lane's verdict.

## Decision

1. **Closing stops the work on a report, on the server, in the same request.** A status change from open to dismissed, fixed, resolved or verified through the console and API close routes (`PATCH /v1/admin/reports/:id` and the bulk route; What's stuck and Fix progress close through PATCH) and the Slack card's Resolve and Dismiss does four things:
   - it ends the report's active claim as `stopped`, as "Stop the run" does;
   - it removes the report from every worker queue;
   - it cancels a cloud fix that has not started;
   - it stops a cloud fix that is already running, as "Cancel" on the dispatch does: the job is cancelled and the vendor run is stopped. GitHub's agent has no stop, so its run may still finish; the result says so and asks to close any PR it opens.

   Closes by release and reply automation do not stop runs: they close a report whose fix has already shipped.

   Amended 2026-12-04 (release 2): the running cloud agent is stopped, and the Slack card's buttons stop runs too.

   The answer says what it stopped, and every close path in the console shows that sentence. The report page names a running fix in the close dialog, and the close button reads "Close report and stop the fix".

   Who may stop the run: anyone allowed to close the report. "Stop the run" alone asks for an owner, an admin or the machine's owner. Once the report is closed, its run has nothing left to fix. Each stop is audited (`fix_dispatch.cancelled`, `source: report_closed`) under the person who closed it.

   One exception: a worker key keeps its own claim when it closes a report its own machine holds. That run is the one closing it.
2. **"Test or false alarm (nobody is told)"** (`false_alarm`) is offered on every report, in the report page, the row close and the bulk close. It closes silently, like spam. The PATCH route still refuses the two reasons Mushi sets itself (`expired_no_progress`, `deferred_over_cap`). No migration: the value was already in `reports_closed_reason_check`.

   Amended 2026-12-30: `expired_no_progress` never closes a report an end user wrote, neither from "Set them aside" nor on its own. That report is answered, or closed by a person with a reason. Reports from checks, agents, the team and tests still expire. A closed report that is taken back starts its 30 days again.
3. **"How was it fixed?"** is an optional field in the "It is fixed: close" dialogs (the report page's agent verdict, What's stuck, Fix progress) and the bulk "Close as fixed". The Status select's Fixed closes without one. The PATCH route takes it as `fixed_how` (with status fixed only) and keeps it as a team note: "How it was fixed: …". A note that fails after the status changed answers ok with a warning, never a 500 that would read "not closed".
4. **"Check this commit"** on an "already fixed" verdict reads only the commit that agent named, from the app's connected GitHub repositories. It answers one of six states, each in a plain sentence: on the default branch, not on it, could not be read, no access, no GitHub, or no commit named. On the default branch, the close dialog opens with the commit as the evidence. The person decides; the check closes nothing. ADR 0082's automatic proof is unchanged.
5. **The Bugs list** filters "Agent says already fixed" (`verdict=already_fixed`). These are reports whose latest attempt says so and that have no open PR, the same rule the row's chip follows.

   The bulk bar has "Close as fixed" with one shared note. One request closes the reports, stamps `fixed_at`, stops their work and adds the note to each. Its answer lists how many closed and which were skipped (already closed) or failed (not found, or note not saved), with the reason for each.

   Undo works. The mutation is logged as `set_status`, the only status action the table's check allows. Undo puts the status back and clears `fixed_at`; it does not restart a run it stopped or re-queue the report.
6. **One run per answer.** A report queued on one lane leaves that queue when the claim finds that another lane answered it after it was queued (a PR, a push, no change, a verdict or gone). A row queued after the answer still runs. Two lanes never held one report at the same time: `uq_work_claims_active_report` stops that. This rule stops the second run in a row.

   The report page no longer says "no stack trace or file to change" when the report has a `Fix:` line and names a page (a route, the `Page:` block or its URL).

## Consequences

- A person who closes a report no longer has to find its run on another page. GitHub's cloud agent is the one case Mushi cannot stop, and the result says so.
- Members and MCP keys that may close a report now also stop its run. The audit row records who.
- `false_alarm` counts now include people's test reports. Nothing reads them as a measure of how accurate Mushi's checks are.
- An already-fixed backlog closes in one request with its evidence. The check reads GitHub only when a person asks, and only for the agent's own commit.
- Rollback: drop the `stopWorkOnClose` calls in `reports.ts`, the answered-elsewhere step in `claimCandidates`, and the `close_fixed` action. None of these needed a migration.
