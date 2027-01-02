# Activity log

Source: https://kensaur.us/mushi-mushi/docs/admin/audit

---
title: Activity log
description: The Activity log records API key, settings, merge and local agent actions. Entries cannot be edited or deleted, and a chain check shows the log is intact.
---

# Activity log

**Route:** `/team?view=audit` (**Team → Activity log**; the old `/audit` address redirects there)

> **Scenario 1:** A pull request was merged last night and you want to know who merged it.
>
> **Scenario 2:** Your security team wants to know who generated API keys in the last
> 30 days and whether any were revoked.

The Activity log in Mushi Mushi records actions taken by people, agents and scheduled
jobs on the active project. Each entry has a time, an actor, a resource and, when the
action stored one, a metadata payload you can expand. The view has four tabs:
**Overview**, **Log**, **Breakdown** and **MCP calls**.

Every plan has it, with no license key. Owners and admins of the project (or of its
team) can read it. Members and viewers see "Only owners and admins can see the audit
log.", the actions they made themselves, and the MCP calls made with their own keys.

---

## Why you can trust it

| Control | What it means |
|---------|---------------|
| **Nothing can be edited or deleted** | The database refuses any change or removal of an entry, for every role, Mushi Mushi's own services included. |
| **Each entry is sealed to the one before it** | Every entry carries a hash of itself and of the entry before it (a chain per project). The header shows **Audit log intact since** a date, or the first entry that does not match. |
| **Kept after a project is deleted** | Entries keep the project's name and team. Owners and admins of the team can still read them. |
| **Recorded first** | Key changes, member and role changes, single sign-on, settings, retention, merges, prompt changes and safety-stop resets write their entry before they run. If the entry cannot be written, nothing changes and you see "Nothing was changed. Mushi Mushi could not record this change in the audit log, so it stopped. Try again in a minute." |
| **Old entries leave only by your policy** | Entries are kept at least 365 days. After that, only your project's retention policy removes them (never under legal hold), and the removal itself is recorded. |

A database superuser could still rebuild a chain. To rule that out too, keep the last
line of a full download (the chain head) somewhere Mushi Mushi does not control, and compare
it with a later download.

---

## What's logged

Not every change writes an entry: the code logs a fixed list of actions. Most settings
changes, including SSO and storage changes, are recorded as `settings.updated` or
`settings.deleted` with the resource type telling you what changed. Examples from that list:

| Action | Description |
|--------|-------------|
| `report.created` / `report.triaged` | A report was filed or triaged |
| `api_key.created` / `api_key.revoked` | An API key was minted or revoked |
| `api_key.refreshed` | An MCP client renewed its hourly connection key (one row per project the connection reaches) |
| `settings.updated` / `settings.deleted` | A setting, SSO provider, storage config and so on changed |
| `fix.reviewed` / `pull_request.merged` | A fix was reviewed; a pull request was merged |
| `fix_dispatch.cancelled` | A fix dispatch was cancelled |
| `project.created` / `project.deleted` | A project was created or deleted |
| `org.member_role_changed`, `org.invite_revoked` | Team membership changes |
| `billing.plan_changed` | The plan changed |
| `mcp.tool_called` | An MCP tool call |

---

## Columns

| Column | Description |
|--------|-------------|
| **Time** | When it happened |
| **Action** | The action name; failure actions (`fix.failed`, `integration.disconnected`) and warning actions (`api_key.revoked`, `plugin.uninstalled`) are highlighted |
| **Actor** | Who did it |
| **Resource** | What the action affected. A report or a fix shows the report's title as a link to it, with the ID in the hover text. It shows the short ID when the report is deleted or restricted |
| **▶** | Expand to see the metadata payload and the full resource ID |

---

## Snapshot

The strip at the top shows **Changes (24h)**, **Failures (24h)** and **All time**. The
Overview tab breaks the last day down by **Human actors**, **Agent actors** and
**System actors**, and names the most frequent action of the last 7 days.

---

## Filtering

| Filter | Options |
|--------|---------|
| **Action** | A fixed list of common action names |
| **Resource** | `report`, `fix`, `settings`, `integration`, `project`, `api_key`, `plugin`, `dsar`, `fine_tuning`, `prompt` |
| **Actor type** | Human / Agent (LLM) / System (cron / webhook) |
| **When** | Last hour / Last 24h / Last 7 days / Last 30 days / All time |
| **Actor email** | Filter to a specific person |
| **Search action / resource** | Free-text search on action and resource |

The **Failures (24h)** card also filters the log to failure or warning outcomes.

Active filters appear as chips in a rail below the toolbar. Click the **×** on any chip
to remove it, or **Clear all** to reset.

---

## Expanding a row

Click a row that has metadata to expand it and see the JSON payload the action stored,
plus the full resource ID. What the payload holds depends on the action; most do not
store a before/after copy.

---

## Export

**Download full log** saves every entry of the project as NDJSON (one JSON object per
line), in chain order, with `chain_seq`, `prev_hash` and `row_hash`. The last line is
the chain head: whether the chain checked out and the latest seal. The download is
itself recorded in the log.

**Export CSV** downloads the entries currently loaded (one page, up to 50) with Time,
Action, Actor, Resource, Resource ID and the metadata JSON.

---

## MCP calls

The **MCP calls** tab lists every MCP tool call on the project: time, tool, result and
time taken. Calls are kept 400 days by default; an owner or admin can set 30 to 3,650
days for the team (`PUT /v1/admin/org/:id/mcp-log-retention`). Members see only the
calls made with their own keys.

---

## Local agent runs

Every run of a local worker (`mushi work`) writes `agent_run.started` when it claims work
and `agent_run.finished` when it ends: the lane, machine, agent, model, outcome, pull
request and how long it took. The agent's transcript and the worker's free-text notes
are never stored. A run whose start cannot be recorded does not start.

---

## Common tasks

### Finding who merged a pull request
1. Type `pull_request.merged` in **Search action / resource**.
2. Set **When** to **Last 24h**.
3. Expand the entry to see its metadata and the actor.

### Security review: who created API keys this month
1. Type `api_key.created` in **Search action / resource** (the Action dropdown lists `api_key.minted`, which the server does not write).
2. Set **When** to **Last 30 days**.
3. Set **Actor type** to **Human**.
4. Review the Actor column.
5. Repeat with `api_key.revoked`, then **Export CSV** each page to share.

### Finding out when a project was deleted
1. Set **Action** to `project.deleted`.
2. Expand the row to see the metadata the deletion stored and the actor.

---

## API

```bash
GET /v1/admin/audit?action=&outcome=&resource_type=&actor=&actor_type=&since=&q=&limit=50&offset=
GET /v1/admin/audit?project=deleted        # entries of deleted projects in your teams
GET /v1/admin/audit/stats
GET /v1/admin/audit/integrity               # the chain check
GET /v1/admin/audit/export                  # NDJSON, ends with the chain head
GET /v1/admin/audit/mcp-calls?scope=mine&tool=&status=&since=&limit=&offset=
GET|PUT /v1/admin/org/:id/mcp-log-retention # { "days": 400 }
```

All of them need an owner or admin, except `mcp-calls?scope=mine`.

---

## Related pages

- [Compliance](/admin/compliance): SOC 2 evidence that references audit data
- [Fixes](/admin/fixes): fix run history
- [Team members](/admin/teams): who has access
