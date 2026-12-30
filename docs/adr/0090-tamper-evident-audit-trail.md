# 0090. The audit trail is append-only, hash-chained, kept after deletion, and written before sensitive actions

Status: Accepted 2026-12-02 by team-lead (Claude) under the owner's approval of
the security release ("please proceed ... complete everything thoroughly").
Date: 2026-12-02

Amends: ADR [0063](0063-reach-first-free-plan-and-free-self-host.md) §4 (the
audit log is no longer a paid-plan difference). Related: ADR
[0030](0030-agent-pr-review-gate.md) (the one gated merge), ADR
[0048](0048-local-workers.md) (local workers and `work_claims`).

Code: migration `20261202220000_audit_trail_tamper_evident.sql`;
`_shared/audit-required.ts` (`requireAudit`, `logAuditRequired`);
`_shared/audit.ts` (`logAudit`, now loud on failure);
`api/routes/audit-trail.ts` (integrity, export, MCP calls, MCP retention);
`api/routes/sso-audit.ts` (log and stats, owners and admins only); console
`pages/AuditPage.tsx`, `components/audit/AuditTrailPanels.tsx`. Tests:
`supabase/tests/audit_trail.test.sql`, `supabase/tests/audit_trail_concurrency.sh`,
`audit-fail-closed.test.ts`, `audit-required-sites.test.ts` (the ratchet),
`audit-trail-routes.test.ts`, `sdk-upgrade-merge-gate.test.ts`,
`AuditTrailPanels.test.tsx`.

## Context

A security review asks four things of an audit trail: it cannot be changed, a
change would be detected, it outlives what it describes, and the actions that
matter cannot happen without it. Before this ADR:

- Append-only was a convention: the table grants allowed edits, and nothing in
  the database refused them.
- Deleting a project also deleted its audit rows and MCP call rows (cascading
  foreign keys).
- Audit rows were written after the action, and a failed write was not
  reported. Plain key create/revoke, project settings and the SDK upgrade
  merge wrote no row.
- The API served the log to every project member, and the console showed it
  only on paid plans.
- Local agent runs were recorded only in `work_claims`, which changes as the
  run goes on.

## Decision

1. **Append-only for every role.** A trigger refuses UPDATE, DELETE and
   TRUNCATE on `audit_logs`, `mcp_tool_invocations` and
   `audit_chain_checkpoints`, and the grants are cut to SELECT and INSERT for
   `service_role` and SELECT for `authenticated`. Two service-only functions
   may delete, and only old rows: `audit_log_prune` (a project's retention
   policy, never under 365 days, never under legal hold; it leaves a checkpoint
   and an `audit.pruned` row) and `prune_mcp_tool_invocations` (default 400
   days, `organizations.mcp_log_retention_days` 30–3650, never under legal
   hold; an `mcp_log.pruned` row per project). The daily
   `mushi_apply_retention()` cron is their only caller. Audit retention below
   365 days is refused by the API.

2. **A per-project hash chain, computed in the database.** Each row gets
   `chain_seq`, `prev_hash` and `row_hash` (sha256 over a fixed encoding,
   `hash_version` 1, timestamps in UTC with microseconds). One
   `audit_chain_heads` row per project is locked while a row is sealed, so
   concurrent writers queue and the chain never forks (tested with five
   concurrent writers). Existing rows were sealed by the migration
   (`backfilled_through_seq`, `backfilled_at`). `audit_log_verify(project)`
   re-computes the chain from the last checkpoint and names the first broken
   or missing entry. Per project, not global, so writers to different projects
   never wait on each other and a customer can verify and export their own
   chain without anyone else's rows.

3. **Rows outlive their project.** The project foreign keys on both tables
   are dropped (a cascade deleted the rows; SET NULL would be an UPDATE). Each
   row keeps the project name and organization id, copied at insert, so a
   deleted project's rows stay readable by that organization's owners and
   admins (`/v1/admin/audit?project=deleted`).

4. **Sensitive actions fail closed.** `requireAudit(c, db, entry | entry[])`
   writes the row first and returns 503 `AUDIT_UNAVAILABLE` ("Nothing was
   changed …") when it cannot; the action does not run. `logAuditRequired`
   is the same for code with no request (it throws). PostgREST gives the edge
   functions no multi-statement transaction, so "first" is the guarantee: no
   change without its record; a failed action may add an outcome row. On this
   branch: API key mint, rotate and revoke (console, CLI, MCP OAuth, account
   keys, runner, ops and worker keys, the project's first key; an MCP OAuth refresh rotates its key in place and writes `api_key.refreshed` first, and a connection a refresh ends gets `api_key.revoked` after the revoke, never holding it back), project
   delete, member role change and removal, invitations, SSO add and disable,
   project settings (secrets shown only as set/cleared), retention and legal
   hold, the queue's breaker release, the audit export itself, MCP log
   retention, and the UX run and SDK upgrade merges. The fix merge routes and
   automatic merges (owned by the merge track), prompt promote and activate
   (owned by the prompts track) and the safety-stop reset (owned by the
   breakers track) call the same helper. `audit-required-sites.test.ts` is a
   ratchet: each listed handler must call it before its first change.

5. **Every other audit write is loud.** `logAudit` never blocks, but a failed
   write is logged, counted per worker (`auditWriteFailureCounts`) and sent to
   Sentry at most once per action per 10 minutes per worker (the Sentry quota
   is fixed).

6. **Owners and admins read it, on every plan.** RLS and the API let project
   owners and admins (and organization owners and admins, for a deleted
   project) read the audit log and the project's MCP call log. Members and
   viewers get "Only owners and admins can see the audit log.", their own
   actions (rows whose actor is them; the API applies this scope, so no
   filter widens it) and the MCP calls made with their own keys. The console's Team → **Activity log** shows
   "Audit log intact since <date>" from the chain check, **Download full log**
   (NDJSON in chain order, ending with the chain head), and an **MCP calls**
   tab. Not plan-gated: `requireEeLicense('audit-export')` is **removed** from
   both audit routes (it never refused a request, it only set eval headers),
   the `audit_log` feature gate is gone from the nav and the Team view, and
   `auditLogEntitlement` is always true for older consoles.

7. **Every local agent run is recorded.** A trigger on `work_claims` writes
   `agent_run.started` when a run is claimed and `agent_run.finished` when it
   ends (done, or the lease expired), on every claim path: run id, kind, lane,
   host, agent, model, outcome, failure kind, PR, duration. Never the agent's
   transcript or the worker's free-text detail. A run cannot start when its
   row cannot be written (the claim fails with it); the end row is best effort,
   because refusing it would only leave a claim stuck.

## Consequences

- A database superuser can still disable triggers and rebuild a chain. The
  export's last line is the chain head; keeping it somewhere Mushi does not
  control (a ticket, an email, a customer's own bucket) detects that too. This
  limit is stated in the docs, not hidden.
- Deleting a project no longer deletes its audit or MCP rows. A data-subject
  erasure that must remove personal data from audit rows is a new, audited
  function, not an UPDATE; none exists yet, and `erase_subject` does not touch
  `audit_logs`.
- When the audit store is down, key changes, merges, member changes and
  settings stop with a clear message instead of happening unrecorded. That is
  the point; the outage shows up in Sentry and the error rate.
- Local agent runs add about two audit rows per run (about 5,600 a month at
  today's volume).
- The billing plans' `audit_log` flag is now unused by the console; the plan
  rows in the database still carry it and can be cleaned up separately.

## Rejected

- **One global chain.** Every writer in every project would wait on one lock,
  and a customer could not verify their chain without seeing other rows.
- **Hashing in the edge function.** Two writers would compute the same
  `prev_hash`; only the database can serialize the chain.
- **`fix_events` kind `agent_run` for local runs.** `fix_events` needs a fix
  attempt; conflict, audit and capture runs have none.
- **Keeping the license gate as a no-op.** Dead middleware on the route reads
  as a gate that does not exist.
- **Making every `logAudit` fail closed.** Report triage and classification
  write thousands of rows; stopping them on an audit outage would take the
  product down for actions a reviewer does not ask to block.

## Evidence follow-ups (2026-12-02, SOC 2 readiness review)

- **Retention sweep rows every day.** `retention-sweep` writes one
  `retention.sweep` row per project on every run, with `outcome` (`swept`,
  `legal_hold`, `skipped`, `partial`) and `deleted_count`, zero included.
  Before, a day with nothing to delete left no row, so the disposal control
  left no proof that it ran. A failed write goes to Sentry and the counter.
- **Control ids match the criteria.** `soc2-evidence` writes C1.2 (disposal,
  was CC6.7), P5.1 (data subject requests, was CC8.1) and `INTEGRATIONS` (the
  customer's integration probe ratio, was A1.2; it is not Mushi's
  availability). Stored rows are never rewritten: readers map an old id onto
  its new one (`_shared/soc2-controls.ts`, console `lib/soc2Controls.ts`), so
  each control keeps one continuous history. CC6.1 reads
  `mushi_rls_policy_coverage_snapshot()`, which gives each table's policy
  count and the privileges anon and authenticated hold on it. RLS off fails.
  RLS on with no policy passes as server-only when no client role holds a
  table privilege, and warns when one does (a grant to open with a policy or
  revoke). TRUNCATE, REFERENCES, TRIGGER and MAINTAIN count as client
  privileges: TRUNCATE ignores RLS, and MAINTAIN allows LOCK TABLE in any
  mode. The rule reads the catalogue; there is no hand-kept allowlist.
- **Client table grants trimmed.** Migration 20261202220200 revokes every
  client privilege on the RLS-on tables that had no policy but still carried
  Supabase's default client grants. It also revokes TRUNCATE, REFERENCES,
  TRIGGER and MAINTAIN (Postgres 17+) from anon and authenticated on every
  public table, including the default privileges for tables created later.
  RLS already denied those rows to clients, and the API exposes no DDL or
  maintenance command, so no client request changes outcome; service_role
  keeps all its privileges.
- **Control-job history kept 400 days.** Migration 20261202220100 keeps
  `cron.job_run_details` for the jobs in `cron_history_control_jobs()`
  (retention, evidence, alerting, safety stops) for 400 days; other jobs keep
  7 days. History deleted before the migration is not recovered. The daily clean-up
  that replaced that migration's two jobs deleted every job's history after
  7 days until 20261230111000 made it read the same list; the list now also
  names that clean-up, the sign-in clean-up and the security check.
- **Key rows come only from the server (2026-12-04).** Migration
  20261204400000 drops any owner insert policy on `project_api_keys`, revokes
  every client privilege on the table, and gives `authenticated` back SELECT
  on every column except `key_hash`. A key row is a working key, so the only
  ways to make one are the audited routes above (console, CLI, MCP OAuth). A
  runtime test checks the grants and refuses a later migration that opens the
  table or `key_hash` to clients again.
