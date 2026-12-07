# 0100. Platform model calls go only to listed vendors, hosted data is stored in Tokyo, and logs have default retention windows

Status: Accepted 2026-12-02 by team-lead (Claude) under the owner's approval of
the security release ("please proceed ... complete everything thoroughly").
Date: 2026-12-02

Amends: ADR [0039](0039-better-models-make-mushi-better.md) (its 2026-11-21
amendment: platform-key calls take provider and model from the KENSAURUS AI
routes; this ADR limits which providers a route may name). Related: ADR
[0063](0063-reach-first-free-plan-and-free-self-host.md) (Free plan 30-day
report retention), ADR [0090](0090-tamper-evident-audit-trail.md) (audit log
and MCP call retention, which this ADR does not change).

Code: `_shared/byok.ts` (`PUBLISHED_ROUTE_PROVIDERS`, `routeProviderAllowed`,
no env fallback for `cursor`); `_shared/llm-failover.ts` (`withPlatformRoute`
filters candidates); console `lib/dataLocation.ts`, `pages/CompliancePage.tsx`;
`retention-sweep/index.ts` (`sweepOperationalLogs`, `firstReportKeepExpired`,
stored objects before rows); `_shared/report-objects.ts`
(`reportObjectPaths`); migration
`20261202300000_subject_rights_and_log_retention.sql`. Tests:
`llm-route-failover.test.ts`, `privacy-subject-rights.test.ts`,
`retention-screenshots.test.ts`, `retention-sweep.test.ts`,
`erase-subject-route.test.ts`.

## Context

A data-processing review of Mushi Mushi Cloud found three places where what
the product did and what the privacy policy said came apart:

- Platform-key model calls followed whatever provider the shared KENSAURUS AI
  routes named. A route row naming a vendor that is not a published
  subprocessor (Together) would have sent report text there. Cursor jobs
  could fall back to a platform `CURSOR_API_KEY` for a customer's project.
- The console offered a region picker (US / EU / JP). Every region host is
  the same Tokyo deployment, so the choice moved no data, but the console
  showed it as if it did.
- `llm_invocations` (for projects with no saved policy), `fix_events` and
  voice-inbox transcripts with no report had no retention at all. The Free
  plan's "keep the first report" rule had no end date. Deleting a report
  removed its row but not its session-replay object, and the 03:30 SQL
  retention job deleted report rows whose screenshot object was still in
  storage.

## Decision

1. **Listed vendors only.** A platform-key route runs only when its provider
   is in `PUBLISHED_ROUTE_PROVIDERS` (`openai`, `openrouter`, `anthropic`), the
   vendors the privacy policy lists for model calls. A route row naming any
   other provider is dropped on the server, logged as a warning, and not
   reported as a configuration fault. A self-host adds vendors with
   `MUSHI_EXTRA_ROUTE_PROVIDERS` (comma-separated). Adding a vendor to the
   hosted list changes `byok.ts` and the privacy policy in the same release.
   Cursor never uses a platform env key; a project brings its own. BYOK keys
   are unchanged.
2. **Tokyo storage, stated plainly.** Hosted data is stored in one Supabase
   project in Tokyo (`ap-northeast-1`). The console no longer shows a region
   picker or region badges; Compliance says "Stored in Tokyo" (or "self-hosted"
   on a self-host). `PUT /v1/admin/residency/:projectId` stays, owner/admin
   gated and inert: it records a label in `projects.data_residency_region`
   and `region_routing`, which nothing reads to move data. It returns when a
   second cluster exists.
3. **Default retention windows.** The daily `retention-sweep`:
   - deletes `llm_invocations` older than 400 days for projects with no saved
     policy (projects with a policy keep their own window), and `fix_events`
     older than 400 days for every project;
   - deletes `fix_change_requests` (what people asked to change in a fix's
     pull request, MB-007) older than 400 days for every project;
   - clears the transcript and summary of voice-inbox sessions that never
     became a report after 30 days;
   - keeps a Free project's first report at most 90 days, then deletes it
     like the others;
   - skips projects on legal hold;
   - writes one `retention.ops_logs` audit row per project where it removed
     something or a delete failed.
   Stored objects (screenshots and session replays) are deleted before their
   report rows, and a row whose object could not be deleted stays for the next
   run. The SQL job `mushi_apply_retention` deletes only reports with no
   stored object and leaves the rest to the edge sweep. `audit_logs` and
   `mcp_tool_invocations` keep the rules of ADR 0090.

## Consequences

- A vendor appears in a route only after the policy names it. A route row
  added on kenji for an unlisted vendor does nothing on Mushi until this list
  and the policy change.
- Region labels saved earlier stay in the database; they are not shown and do
  not matter. Self-hosting is the answer for data that must stay elsewhere.
- Long-running hosted projects lose model-call and fix-event history older
  than 400 days unless they save a longer policy.

## Rejected

- A weekly sweep of storage objects no report references. It would delete
  the 13 orphan screenshots already in production; that is an owner decision,
  not a default.
- Hiding the region picker while still letting it "pin". A pin that changes
  nothing is the problem being fixed.
- Deleting `llm_invocations` younger than the spend-ledger floor
  (`MIN_TRACE_RETENTION_DAYS`): budgets and billing read the last 30 days.
- Masking typed values in React Native and Capacitor native screenshots: a
  native window capture is one flat image, and the JavaScript SDK cannot find
  text fields in it without a native module. Documented instead.
