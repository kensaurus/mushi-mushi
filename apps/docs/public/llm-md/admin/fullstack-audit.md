# Full-stack audit

Source: https://kensaur.us/mushi-mushi/docs/admin/fullstack-audit

---
title: Full-stack audit
description: The Full-stack audit in Mushi Mushi runs one health check across RLS gaps, recent backend errors and API contract drift, and returns a readable scorecard.
robots:
  index: false
  follow: true
---

# Full-stack audit

**Route:** `/fullstack-audit` (sidebar: **Health › Scans › Full-stack audit**, operators only)

Full-stack audit is one list of every check Mushi Mushi runs on your app, with the
worst first. Pick a check and its open findings stand beside the list. On a phone
the list has the page, and a check opens in its place.

**First on the page:** one sentence with the exact number of open errors and
warnings (counted on the server, not from the list) and **Copy fix prompt for the
top finding**: the check, the file and line, the rule and what to do, ready to
paste into your editor.

> **Scenario:** It's Monday standup. You need a readable health summary (RLS
> gaps, recent backend errors, API contract drift) without opening five
> different tabs.

---

## The list

| Group | What is in it |
|-------|---------------|
| **Checks to look at** | Checks with open findings, checks whose last run could not finish, and results that are too old to trust. **Known holes in your dependencies** is one of them. |
| **Your backend** | **Database health** of the linked Supabase project, and **Audit result** right after you run an audit. |
| **Checks OK** | Checks whose newest run found nothing. The group is folded. |

Every row says **Needs you**, **OK** or **Not checked**, and why. A
check that could not finish, or whose result is old, reads **Not checked**: no
finding there is not a pass. An app no check has seen yet says so too.

The list has the newest run of every check, by name: the eight inventory gates,
schema drift, code health, the drift checks for design, CI, deploy and env vars,
Mushi Mushi setup checks, the app hole checks and the store review checklist.

Each row has its own address (`/fullstack-audit?item=schema_drift`), so you can
send a check to someone. Older links with `#check-…`, `#dependency-holes` and
`#database-health` still open the right row.

---

## A check and its findings

A check says when it last ran and on which commit, what it looks at, and lists
every open finding under the rule it breaks, with the file and line. Ten show at
first; **Show more** opens the rest. **Fix all N: copy prompt** makes one prompt for
every finding of that check, each finding has its own **Copy fix prompt**, and
**Dismiss** takes one away and asks for the reason.

This list is available on **every plan**. It reads
`GET /v1/admin/inventory/:projectId/findings`, the same data as the MCP tool
`list_gate_findings`. If only the newest 500 findings could be read, the page says
so. Running gates, crawls and test generation still need a plan with the
inventory features.

### Known holes in your dependencies [#dependency-holes]

Published security holes in the exact versions your app uses, as one upgrade per
package ([known holes](/concepts/known-holes)). What ships to your users comes
first; packages used only in development, and the ones you dismissed, are folded.
Each upgrade has its report, a fix prompt and its advisories. **Check now** reads the
lockfiles again, and the result shows here by itself. **Reports a day**, at the end,
sets how many bug reports the daily check may file.

### Database health [#database-health]

A live read of the linked Supabase project: its size against the compute tier,
how much is read from memory, the open connections, what to do about it, and the
top issues of the Supabase advisors with their fix links. The busiest queries, the
biggest tables and the unused indexes open on request. When several apps share
one project, it names them.

---

## Run audit

**Run audit** calls `POST /v1/admin/projects/:id/audit`. It reads the linked
backend, starts the old checks again and opens **Audit result**:

| Part | What it surfaces |
|------|------------------|
| **Your backend** | Whether a Supabase project and token are linked |
| **Problems in your backend** | Security and performance findings of the Supabase advisors, tables without row-level security, and recent backend errors |
| **Could not be read** | Every part that failed (the settings, the advisors, the logs, the table list or the gate runs) |
| **Started again** | The old checks the audit started. Their new results show in the list by themselves. |

If a part could not be read, the verdict is **Incomplete**, never **All clear**. The
result shows only right after the run; press **Run audit** for a new one.

---

## Mushi Mushi setup checks and "Apply suggested caps" [#mushi-setup-checks-and-apply-suggested-caps]

Once a day Mushi Mushi checks its own setup for each app (gate `radar`): a provider
key the provider now rejects, a webhook that never delivered, a stale code
index, and **missing spend caps**. The spend-cap check flags a project with no
monthly AI budget, and auto-fix limits that are not set (a warning while
auto-fix is on, a note while it is off).

That finding has an **Apply suggested caps** button. It shows each cap before
anything changes:

- a monthly AI budget of about twice your last 30 days of AI spend, at least
  $10, so it does not stop triage on the day you apply it;
- $2 of auto-fix spend per 30 days and 3 automatic fixes a day.

The suggestion comes from the last daily check, so the button reads your
current settings first, and again when you confirm. A cap someone set since the
check ran is left as it is, and the dialog names it. If every suggested cap is
already set, nothing is sent. If the current settings cannot be read, nothing is
sent either. The button saves the remaining caps through
`PATCH /v1/admin/settings` and needs a signed-in project admin, so an API key or
MCP client cannot apply them. Change or clear them any time in
**Settings → General → Spend limits**. The finding clears on the next daily
check.

---

## Prerequisites

Set the Supabase project ref under **Settings → General → Your database → Supabase project**,
then add a scoped Supabase access token under **Settings → AI keys → Supabase**:
this one project only, with Database, Edge Functions, Advisors and Logs set to
Read, and an expiry. CLI equivalent: `mushi audit`.

---

## CLI

```bash
mushi audit
mushi audit --json
mushi audit --project-id <uuid>
```

---

## Related pages

- [Code size](/admin/code-health) — bundle + god-file trends from CI ingest (Mushi Mushi health → Code size)
- [Schema changes](/admin/drift) — scheduled schema drift findings (Mushi Mushi health → Schema changes)
- [Mushi Mushi health](/admin/health) — Slack / Sentry / GitHub probe status
- [User stories](/admin/inventory) — the same findings next to the inventory graph (inventory plans)
