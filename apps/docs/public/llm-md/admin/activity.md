# User activity

Source: https://kensaur.us/mushi-mushi/docs/admin/activity

---
title: User activity
description: The User activity view on Home in the Mushi Mushi console shows an app's end-user sessions, top pages, and signed-in vs anonymous users over the last 30 days.
---

# User activity

**Route:** `/portfolio?view=users` (**All apps → User activity**). The old `/activity` and
`/dashboard?view=users` links redirect there.

> **Scenario:** You want to know whether end users are actually opening sessions
> in this project, which routes they hit, and how many of them are identified
> versus anonymous — over the last 30 days.

User activity is the per-app engagement view in Mushi Mushi. It reads SDK session telemetry
(session start / heartbeat / end, page views, identity) and pairs it with report
counts for the same window.

---

## What you see

| Section | Meaning |
|---------|---------|
| **Sessions (30d)** | Sessions in the window |
| **Unique devices (30d)** | Unique devices, and how many people your app named during a visit (signed in) |
| **Avg page views** / **Avg session** | Page views per session and session length |
| **Devices a day — last 30d** | Distinct devices that visited each day |
| **Who uses the app** (or **Sessions by sign-in**) | Identified vs anonymous traffic |
| **Open reports** | Open, Critical and High counts, each linking to the filtered bug list |
| **Top pages by views** | Routes ranked by page views |

The window is fixed at **30 days**: today and the 29 days before it, counted from midnight UTC. Bots are left out.

**Idle tabs.** A session's length runs from its first request to its last. By default an
open, visible tab sends a heartbeat each minute for as long as it stays open, so a tab left
open and forgotten keeps counting. To stop that, set `analytics.idleTimeoutMs` in the SDK
(`1_800_000`, 30 minutes, is the usual choice). Then an open tab sends a heartbeat only while
someone has used the page within that time. A tab left alone longer goes quiet, and its
session ends at the last heartbeat. When the visitor comes back (to an idle tab, or to a tab
that was hidden or in the back/forward cache), the same session carries on if its last request
was within that time; otherwise a new session starts. Mushi Mushi's own console uses 30 minutes.

---

## Data source

```
GET /v1/admin/activity?window=30
```

Requires a console JWT and the active project (`x-project-id` via `apiFetch`).
Backed by the `project_activity_summary` RPC.

If numbers are zero after a real install, confirm the SDK has `trackSessions`
enabled (default on), that **Count visits** is on for the app under **Manage apps** (the page says when it is off),
and that ingest is healthy under [SDK health](/admin/sdk-health).
With `trackSessions: 'on-demand'` visits are recorded only while a recording
window is open on the page ["Where people get stuck"](/admin/journeys), or in a tab
opened with `?mushi_journeys=1`.

---

## Related

- [Overview](/admin/overview) — every app in the team
- [Thank-you points](/admin/rewards) — points and tiers that depend on identified users
- [Bugs](/admin/reports) — triage the bugs counted under “Open reports”
- Session tracking shipped in `@mushi-mushi/web` / `@mushi-mushi/core` **1.25.0**
  (see `docs/CHANGELOG.md`)

  Anonymous traffic still produces sessions and page views. Rewards and
  cross-app “My Reports” need `identify()` so users land in the identified split.
