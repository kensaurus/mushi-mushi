# SOC 2 readiness

Source: https://kensaur.us/mushi-mushi/docs/security/soc2

---
title: SOC 2 readiness
description: Mushi Mushi's SOC 2 readiness, not certification. Nightly evidence checks for RLS, retention, audit-log volume, DSAR lag and integration health, retention per project, DSAR tracking, backups.
---

# SOC 2 readiness

> **Scenario:** Your customer's procurement team asks how bug-report data is controlled. You want to show which controls are checked automatically and where the evidence lives.

Mushi Mushi is **not SOC 2 certified** and no auditor has reviewed it. The server collects evidence toward SOC 2: a nightly job snapshots a small set of controls, retention windows are enforced by cron, and data-subject requests are tracked. This is a starting point for an audit, not a substitute for one.

  All of it is in the admin console under **Compliance** (tabs: Overview, Evidence, Retention, DSARs, Residency). **Refresh evidence** takes a new snapshot on demand.

## Automated controls

The `soc2-evidence` edge function runs daily at 04:30 UTC and writes one row per project and check to `soc2_evidence`, with a `pass`, `warn` or `fail` status and the raw payload.

| Control | What is checked | Frequency |
| --- | --- | --- |
| CC6.1 Logical access | Every public table has RLS on (`fail` if one does not), and clients reach data only through a policy. A table with RLS on and no policy passes as server-only when neither `anon` nor `authenticated` holds a SELECT, INSERT, UPDATE or DELETE grant on it; if a client role holds one, it is a `warn` with the table listed. Until the policy-aware check is deployed, this check reads RLS flags only and reports `warn`, never `pass` | Daily |
| C1.2 Confidential data disposal | The project has an explicit row in `project_retention_policies` (warns when defaults apply) | Daily |
| CC7.2 Operational monitoring | `audit_logs` volume over the last 7 days | Daily |
| P5.1 Data-subject requests | Pending access or erasure requests older than 30 days (`fail`) | Daily |
| Your integrations | 7-day success ratio of the probes Mushi Mushi runs against your own integrations, such as Sentry or your Supabase project. This is not Mushi Mushi's own uptime, so it carries no availability (A1) code; for uptime see [Status & uptime](/operating/status) | Daily |

Older rows used other codes: `CC6.7` for the retention check, `CC8.1` for data-subject requests and `A1.2` for integration probes. Stored rows are never rewritten. The console and the Compliance overview show them under the codes above, and the raw evidence API returns each row with the code it was stored under.

Other controls rely on the platform rather than on Mushi Mushi code:

| Control | Mechanism |
| --- | --- |
| Encryption in transit | TLS on the HTTPS API, edge functions and console |
| Encryption at rest | Supabase disk encryption; model and storage credentials in Supabase Vault |
| Backups | Supabase daily physical backups of the database, kept 7 days (Pro plan). Point-in-time recovery is not enabled, so a restore can lose up to a day of changes. Files in Storage (screenshots, replays) are not in these backups. No restore test has been recorded yet |

## Audit dashboard

In the admin console: **Compliance**.

- **Evidence**: the latest snapshot per control, with the payload JSON for an auditor.
- **Retention**: each project's windows and legal hold, plus the last sweep.
- **DSARs**: filed requests and their status.
- **Residency**: the region each project is pinned to.

## Generating evidence manually

Click **Refresh evidence** under **Compliance**, or call the edge function with the service-role key:

```bash
curl -X POST https://<your-project>.supabase.co/functions/v1/soc2-evidence \
  -H "Authorization: Bearer <service-role-key>"
```

New rows appear in `soc2_evidence` when the call returns.

## Data retention policies

Retention is set per project in **Compliance → Retention** and stored in `project_retention_policies`:

| Column | Default | Notes |
| --- | --- | --- |
| `reports_retention_days` | 365 | Must be greater than 0 |
| `audit_retention_days` | 730 | Must be greater than 0 |
| `llm_traces_retention_days` | 90 | Must be greater than 0 |
| `byok_audit_retention_days` | 365 | Must be greater than 0 |
| `legal_hold` | off | When on, nothing in the project is deleted |

On Mushi Mushi Cloud the daily `retention-sweep` job also applies your plan's window (Free 30 days, Builder 90, Studio 180) when the project has no explicit policy. It hard-deletes expired reports and writes one `audit_logs` row (`retention.sweep`) per project on every run, including runs that delete nothing. The row records the count, the window and where it came from (your policy, your plan, or the fallback), and an outcome: `swept`, `legal_hold` (nothing deleted), `skipped` (nothing deleted that day, with the error) or `partial` (a delete batch failed, with the error).

## DSAR (Data Subject Access Request)

File a DSAR in the admin console (**Compliance → DSARs**) or through the admin API with a signed-in user's access token:

```bash
curl -X POST https://<your-project>.supabase.co/functions/v1/api/v1/admin/compliance/dsars \
  -H "Authorization: Bearer <user-access-token>" \
  -H "Content-Type: application/json" \
  -d '{"projectId": "<project-id>", "request_type": "access", "subject_email": "user@example.com"}'
# Returns the new data_subject_requests row (status: pending).
```

`request_type` is one of `access`, `export`, `deletion` or `rectification`. The row is the audit trail, not the export: you fulfil the request, then `PATCH /v1/admin/compliance/dsars/:id` with `status: "completed"` (and an optional `evidence_url`) records who completed it and when.
