# Overview (Apps view)

Source: https://kensaur.us/mushi-mushi/docs/admin/overview

---
title: Overview (Apps view)
description: The Overview view on Apps in the Mushi Mushi console shows seven-day activity and open bugs for every connected app in a team at a glance.
---

# Overview

**Route:** `/portfolio?view=apps` (**All apps → Overview**). The old `/overview` and
`/dashboard?view=apps` links redirect there. For setup state, hole checks and spend across apps, see [Apps](/admin/portfolio).

> **Scenario:** You manage several connected projects and want a single org-scoped
> glance at 7-day activity and open tickets before diving into any one app.

In Mushi Mushi, Overview covers every app in the active team. Each row is one
connected app: its sessions and devices this week, its open bugs and when the last bug
came in. Each part of the row is a link that switches the active app: the name opens
**Home**, the numbers **User activity**, the bug count **Bugs**, and **Recipe** shows
when the app has a recipe state.

---

## What you see

| Element | Meaning |
|---------|---------|
| **Portfolio totals** | Sessions and devices this week, and open-ticket counts, across projects |
| **App rows** | Per-project sessions and devices this week, open + critical reports, last report time |
| **Sessions a day** | Sessions per day this week on that project; the bars add up to the row's count |
| **Health tone** | Critical if any critical reports; then not connected (no SDK heartbeat ever) or silent (heartbeat stopped); warn if open reports &gt; 5; quiet if no sessions in 7 days; otherwise ok |
| **Links in a row** | Switch the active app, then open User activity, Bugs, Home or Recipe |

Rows sort so apps that need attention come first. Apps with no sessions this week, and apps
with **Count visits** off, have a list of their own below.

---

## Data source

```
GET /v1/admin/portfolio
```

Requires a console JWT and `X-Mushi-Org-Id` (set automatically from the org
switcher). Backed by the `org_portfolio_summary` RPC.

Empty state means no apps are linked to this team yet: **Create your first project →**
opens [Set up](/admin/onboarding).

---

## Related

- [User activity](/admin/activity) — per-app session and engagement detail (30-day window)
- [Home](/admin/dashboard) — the summary for the active app
- [Bugs](/admin/reports) — triage queue
- SDK session telemetry is emitted by `@mushi-mushi/web` / `@mushi-mushi/core`
  (opt out with `trackSessions: false` in `MushiConfig`)

  Overview covers the whole team. User activity and most other console pages cover one
  app: use a link in the app's row to switch app before drilling in.
