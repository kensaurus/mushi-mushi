# 0092. Automatic safety stops, kill switches, and a budget check that fails closed

Status: Accepted 2026-12-02 by team-lead (Claude) under the owner's security
release request.
Date: 2026-12-02

Related: ADR [0054](0054-health-checks-one-registry.md) (the opt-in health gate, which stays
separate), ADR [0083](0083-proof-for-every-agent-kind.md) (merge proof).
Code: migration `20261202230000_automatic_safety_stops.sql`,
`_shared/safety-stops.ts`, `_shared/safety-sweep.ts`, `_shared/safety-notify.ts`,
`api/routes/safety.ts`, `apps/admin/src/pages/SafetyStopsPage.tsx`.
Tests: `automatic-safety-stops.runtime.test.ts` (PGlite),
`safety-stops.test.ts`, `work-routes.test.ts`, `llm-budget-enforcement.test.ts`,
`apps/admin/src/lib/safetyStops.test.ts`. Docs: `apps/docs/content/admin/safety-stops.mdx`.

## Context

Automatic work had only static caps. Nothing paused fixes or merges when merged
fixes kept failing CI or being reverted, when AI spend jumped, or when a lane
failed over and over. A failed monthly budget read let the AI call through.
There was no global pause, spend alerts fired only when a budget was set, and
nobody saw behaviour trends.

Live data (read only, 2026-12-02) set the numbers. Incident days had 47, 20, 13,
7, 7, 7 and 5 merged-fix regressions; normal days 0 to 2. Normal daily AI spend
was cents; the incident week ran $5.57 to $14.13 a day, 3 to 60 times the
7-day average. Normal cloud failure streaks were 1 to 4, incidents 8 to 21.
Normal lane streaks stayed at 7 or below; ten lanes reached 10 or more.

## Decision

1. **Safety stops per app**, in SQL (`safety_evaluate`), rolling windows that
   start after the last reset:
   - `regressions`: distinct regressed fixes in the window ≥ 5 (24 h);
   - `spend_spike`: window spend ≥ max(3 × the 7-day baseline scaled to the
     window, $5);
   - `spend_ceiling`: window spend ≥ $25;
   - `failure_streak`: the last 8 cloud fix jobs, or the last 8 counted runs
     of one lane, all failed, within 7 days (since 2027-01-01 a run that fixes
     several bugs together counts once, not once per bug).

   Thresholds live on `project_settings` with a CHECK on their bounds.
   App-wide stops pause dispatch, fix runs, local lanes and automatic merges;
   cloud and lane stops pause only those. One open stop per app and scope.
2. **Every path asks** through `safety_check` before it starts or merges work:
   the dispatch helper, the dispatch route, the fix worker, gated merge and
   release trains, and the local claim API. BEFORE INSERT triggers on
   `fix_dispatch_jobs` and `work_claims` refuse the row while a stop or switch
   is on, so a path that forgets to ask is still held. A person merging from
   the console is held only by the merge switch.
3. **Fail closed.** A check that cannot be read refuses, with a plain message.
   The one exception is a database without this migration (missing function
   or table), which logs and allows, so the edge deploy order cannot stop
   every app. The monthly AI budget check now fails closed too; Stage 1
   triage falls back to rules.
4. **Kill switches** (`automation_switches`): fix, dispatch, merge and AI calls,
   per app (owner or admin) and for the platform (operator). The AI switch is
   read before every model call, cached 30 s per isolate.
5. **Reset only by a person**: owner or admin, console session, reason of at
   least 5 characters, in SQL (`safety_reset`). A reset, a switch change or a
   threshold change writes its audit row first through `requireAudit`
   (ADR 0090); when that row cannot be
   written nothing changes and the console says so (503 `AUDIT_UNAVAILABLE`).
   The SQL then writes the change and its `safety_events` row. A trip is
   audited inside `safety_evaluate` as a system row. The platform switch has
   no project, so its record is its `safety_events` row only.
6. **Alerts**: a tripped stop notifies once (email, Slack, operator), claimed by
   `notified_at`, retried by the hourly sweep, and shows first on Needs you.
   Apps with no budget get a $50 monthly spend alert (alert only;
   `monthly_llm_alert_usd`, null turns it off).
7. **Behaviour drift**: `agent_behaviour_daily` rolled up nightly by pg_cron;
   `agent_behaviour_drift` compares the last 7 days with the 28 before and
   flags a sustained drop in approvals, a rise in holds, reverts or cost per
   fix, or a long failure streak; one alert per signal per week; plain words on
   Health > Safety stops.

## Consequences

- Apply the migration before deploying the functions. Functions deployed first
  run unguarded (logged) until it lands; nothing trips on deploy.
- A database outage now blocks new automatic work and AI calls instead of
  letting them through. That is the point; the messages say to retry.
- The health gate (ADR 0054) stays opt-in and fail-open; it judges a release,
  this judges Mushi's own behaviour.

## Rejected

- Fixed calendar windows: a deploy on a bad day would trip on history.
- Letting a key or MCP client reset a stop: a stop exists to need a person.
- Stopping on the default spend alert: a stop needs an owner's explicit budget.
