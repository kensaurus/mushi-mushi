# Compliance

Source: https://kensaur.us/mushi-mushi/docs/admin/compliance

---
title: Compliance
description: The Compliance view in the Mushi Mushi console has SOC 2 control evidence, retention policies, data subject requests and residency, and prints an evidence PDF.
---

# Compliance

**Route:** `/team?view=compliance` (**Team → Compliance**; the old `/compliance` address redirects there)

Compliance needs the `soc2` entitlement, which only the **Enterprise** plan includes.
Without it the Team tab is hidden, and opening the address shows which plan includes it.

> **Scenario 1:** A customer asks how you handle security before signing. You want
> to show the current control status and retention settings in one place, and
> download the audit log with its chain seal (Team → Activity log), without a meeting. Mushi Mushi is
> not SOC 2 certified; it collects evidence toward it.
>
> **Scenario 2:** A user emails saying they want all their data deleted (GDPR Article
> 17). You need to log the request, track its status, and respond within 30 days.

The Compliance view in Mushi Mushi handles both in the console. It has five tabs:
**Overview**, **Evidence**, **Retention**, **Data requests** and **Residency**.

---

## Navigating the page

On the Overview tab, filter chips focus the page:

| Chip | Shows |
|------|-------|
| **All** | Every section: controls, data requests, retention, residency |
| **Open** | Failing or warning controls, plus open data requests |
| **Failing** | Failing controls, plus open data requests 21 days old or older |
| **At risk** | Controls with warnings |
| **Legal hold** | Projects on legal hold; retention sweeps are paused |

The **Summary** line shows **Controls** (passing out of total), **Open data requests**,
**Legal holds** and where the data is **Stored in**.

---

## SOC 2 control evidence

The evidence table shows a snapshot of your control state across SOC 2 trust service
criteria. Each row is a control that the `soc2-evidence` edge function assesses
automatically.

| Status | Meaning |
|--------|---------|
| **PASS** ✓ | Control is satisfied — evidence is clean |
| **WARN** ⚠ | Control is partially satisfied — needs attention |
| **FAIL** ✗ | Control is violated — action required before audit |

Each row shows the control, its status, the project and when it was checked. **View** on a
row opens the raw JSON evidence that was used to compute the status.

**To generate a fresh snapshot:** click **Refresh evidence**. This triggers the
`soc2-evidence` edge function which re-assesses all controls against the current state.

**To export for an auditor:** click **Export PDF**. It opens the browser's print dialog
for the page, so you can save it as a PDF.

---

## Data residency

The **Residency** tab says where the data is stored. On Mushi Mushi Cloud that is
Tokyo, Japan (AWS `ap-northeast-1`) for every project. There is no region to choose:
the console used to show a region picker, but it moved no data, so it was removed. A
self-hosted instance stores data wherever you run its database and file storage. See
[Data residency](/security/data-residency).

---

## Retention policies

Control how long Mushi Mushi keeps different data categories for each project. A project
with no custom policy shows **Set a custom policy**.

| Category | Default | When to change |
|----------|---------|---------------|
| **Reports** | 365 days | Shorten if you have GDPR delete obligations; lengthen for longer-term trend analysis |
| **Audit log** | 730 days | Keep at 730 (2 years) for SOC 2 CC7.2; shorten only if legally required |
| **AI call logs** | 90 days | The record of every AI call. Lengthen it if you compare models over longer periods; at least 35 days are always kept |
| **AI key changes** | 365 days | The log of AI keys added, replaced, tested and removed. Keep at 365 to show who changed a key |

**Fix review records** (fixed windows, not configurable): Mushi Mushi records who decided each fix pull
request (a person, a fold, Mushi Mushi itself, or someone else) and how much review it got: GitHub reviews
and how long a fix's detail stayed open in the console, as a range such as "under 1 minute", never
the exact time and never who looked. These raw review rows become daily counts after **90 days**,
and the GitHub account name on a decision is cleared after **90 days**. The nightly sweep does both
and skips projects on legal hold.

**Place on legal hold** / **Lift legal hold**: suspends automated deletion for a project.
Use it when you receive a litigation hold notice.

Changing a value opens a confirmation that says what the nightly sweep will delete;
the change saves when you confirm.

---

## Data Subject Access Requests (DSAR)

Use this section to manage requests from users exercising their rights under GDPR, CCPA,
or similar regulations.

### Filing a DSAR

1. On the Data requests tab, choose the **Request type**: Access, Export, Deletion or Rectification.
2. Enter the **Subject email**, and the **Subject user ID (optional)** if you have it.
3. Add **Notes (optional)** with any context from the user's email.
4. Click **File request**.

The request appears in the list as **Pending**.

### DSAR workflow

| Status | Action | When |
|--------|--------|------|
| `pending` | **Start triage** | Soon after receipt |
| any open | **Export data** | Downloads everything the project holds about the subject as JSON (needs the subject user ID) |
| open deletion | **Erase data…** | Erases the subject's reports, comments, screenshots, voice notes, sessions and model-call traces; you type the user ID to confirm. The request is marked completed once every trace is deleted |
| `in_progress` | **Complete** | When data export/deletion is done |
| `in_progress` | **Reject…** | Only with a valid legal basis; you must give a **Rejection reason** |

**Export data** and **Erase data…** are for project owners and admins. Each writes an
audit row before it runs (`compliance.dsar.exported`, `compliance.dsar.erased`); if the
audit log cannot be written, nothing happens. Both need the **Subject user ID**: the
user's ID in your app, the one the SDK sends. Reports are filed under that ID, not under
an email address. Model-call traces are deleted from Langfuse last, usually within 15
minutes. If Langfuse refuses or does not answer, everything else is still erased, the
request stays `in_progress` with the number of traces that wait, and Mushi Mushi tries
again every day. The request completes by itself when they are gone.

**Age** turns amber at 21 days and shows **overdue** at 30 days for an open request.
Open requests 21 days old or older also appear under the **Failing** chip.

---

## Common tasks

### Preparing for a SOC 2 audit
1. Open the **Failing** filter and resolve every failing control first.
2. Switch to **At risk** and plan remediation for controls with warnings.
3. Click **Refresh evidence** to get a fresh snapshot.
4. Click **Export PDF** and share with your auditor.

### Responding to a deletion request (GDPR Article 17)
1. Choose **Deletion**, enter the subject email, then **File request**.
2. Click **Start triage**.
3. Click **Erase data…** and type the user ID to confirm. Filing a request does not delete
   anything by itself. Your backend can also call `POST /v1/sdk/erase-subject` for that
   end user (for example when the account is deleted in your app).
4. **Erase data…** marks the request completed. If some model-call traces still wait to
   be deleted, the request says how many and completes by itself. If you erased from your
   backend, click **Complete** once the answer says `complete: true`.
5. The DSAR row stays as your compliance record.

### Answering an access or export request (GDPR Articles 15 and 20)
1. File the DSAR with the **Subject user ID**.
2. Click **Export data**. The JSON file holds the subject's reports, comments, follows,
   notification settings, sessions, support tickets, assistant messages, voice notes and
   screenshot links (each link works for one hour).
3. Send the file to the person, then click **Complete**. Your backend can get the same
   export with `POST /v1/sdk/export-subject` and a token with purpose `export-subject`.

---

## API

```bash
GET   /v1/admin/compliance/stats
GET   /v1/admin/compliance/evidence
POST  /v1/admin/compliance/evidence/refresh
GET   /v1/admin/compliance/retention
PUT   /v1/admin/compliance/retention/:projectId    { reports_retention_days, audit_retention_days, llm_traces_retention_days, byok_audit_retention_days, legal_hold, legal_hold_reason }
GET   /v1/admin/compliance/dsars
POST  /v1/admin/compliance/dsars                   { projectId, request_type, subject_email, subject_id, notes }
PATCH /v1/admin/compliance/dsars/:id               { status, rejection_reason, evidence_url, notes }
POST  /v1/admin/compliance/dsars/:id/export        owner/admin; audit row first
POST  /v1/admin/compliance/dsars/:id/erase         { confirm: "<subject user id>" }; owner/admin; audit row first
GET   /v1/admin/residency
PUT   /v1/admin/residency/:projectId               { region }
```

---

## Related pages

- [Audit log](/admin/audit): source data for many SOC 2 controls
- [Security → Data residency](/security/data-residency): infrastructure and encryption detail
- [Security → SOC 2](/security/soc2): the control framework Mushi Mushi maps to
