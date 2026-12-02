# SOC 2 readiness

Source: https://kensaur.us/mushi-mushi/docs/security/soc2

---
title: SOC 2 readiness
description: Mushi Mushi's SOC 2 readiness, not certification. Nightly evidence for access, retention, DSAR and availability controls, retention per project, DSAR tracking.
---

# SOC 2 readiness

> **Scenario:** Your customer's procurement team asks how bug-report data is controlled. You want to show which controls are checked automatically and where the evidence lives.

Mushi Mushi is **not SOC 2 certified** and no auditor has reviewed it. The server collects evidence toward SOC 2: a nightly job snapshots a small set of controls, retention windows are enforced by cron, and data-subject requests are tracked. This is a starting point for an audit, not a substitute for one.

  All of it is in the admin console under **Compliance** (tabs: Overview, Evidence, Retention, DSARs, Residency). **Refresh evidence** takes a new snapshot on demand.

## Automated controls

The `soc2-evidence` edge function runs daily at 04:30 UTC and writes one row per project and control to `soc2_evidence`, with a `pass`, `warn` or `fail` status and the raw payload.

| Control | What is checked | Frequency |
| --- | --- | --- |
| CC6.1 Logical access | `mushi_rls_policy_coverage_snapshot()` lists every public table, whether RLS is on, and how many policies it has. RLS off fails; RLS on with no policy (only the service role can read the table) warns, so each one is a reviewed choice | Daily |
| C1.2 Disposal | The project has an explicit row in `project_retention_policies` (warns when defaults apply) | Daily |
| CC7.2 Operations | `audit_logs` volume over the last 7 days | Daily |
| P5.1 Data subject requests | Pending access or erasure requests older than 30 days | Daily |
| INTEGRATIONS | 7-day success ratio of the probes Mushi Mushi runs against your own integrations. This is evidence about your integrations, not Mushi Mushi's availability, so it has no A1 id | Daily |

Before 2026-12-02 these rows were labelled CC6.7, CC8.1 and A1.2. Old rows keep those ids as history; the Compliance overview counts only the current ids.

The run history of these scheduled controls (retention, evidence, alerting, safety stops) is kept for 400 days in `cron.job_run_details`; other scheduled jobs keep 7 days.

Other controls rely on the platform rather than on Mushi Mushi code:

| Control | Mechanism |
| --- | --- |
| Encryption in transit | TLS on every Supabase endpoint |
| Encryption at rest | Supabase disk encryption; model and storage credentials in Supabase Vault |
| Backup / DR | Supabase backups and point-in-time recovery on the hosted project |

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

On Mushi Mushi Cloud the daily `retention-sweep` job also applies your plan's window (Free 30 days, Builder 90, Studio 180) when the project has no explicit policy. It hard-deletes expired reports and writes one `audit_logs` row per project on every run, with the count, including days with nothing to delete and projects on legal hold.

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
