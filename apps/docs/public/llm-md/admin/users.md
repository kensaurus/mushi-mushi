# All users

Source: https://kensaur.us/mushi-mushi/docs/admin/users

---
title: All users
description: All users is an operator-only directory of every Mushi Mushi account with plan, MRR and churn; other visitors see a not-found page instead.
---

# All users

**Route:** `/users` (sidebar: **Operator › All users**, shown to super-admins only)

All users is a super-admin directory of every account that has signed up for
Mushi Mushi. It shows MRR, churn, plan distribution and per-user detail. It is only
accessible to Mushi Mushi operators; other visitors see a not-found page.

This page is visible only to accounts whose `app_metadata.role` is `super_admin`.
Regular org admins cannot use it: the API returns an opaque `404 NOT_FOUND`
(not `403 FORBIDDEN`) so the endpoints cannot be discovered.

---

## Who pays

One line at the top of the page, with the share of paying accounts drawn as a bar:

| Metric | Description |
|--------|-------------|
| **Accounts open now** | Accounts open now. Closed accounts and Mushi Mushi's own 24-hour test accounts are not counted, so it can go down |
| **Paid users** | Users on a paid plan |
| **MRR (USD)** | Monthly recurring revenue |
| **Signups · 7d** | New signups in the last 7 days |
| **Signups · 30d** | New signups in the last 30 days |
| **Churn · 30d** | Users who cancelled in the last 30 days |

---

## User directory

**Everyone** is a searchable, filterable table of all users:

| Column | Description |
|--------|-------------|
| **Email** | User's email address |
| **Signed up** | Relative timestamp |
| **Plan** | Current plan badge |
| **Apps** | Number of apps the user owns |
| **Bug reports, 30 days** | Reports across all their apps in the last 30 days, with a bar on the scale of the page's highest |
| **Last report** | Relative timestamp of their most recent report |
| **Last sign-in** | Relative timestamp |
| **→** | Hover chevron — click to open user detail drawer |

**Filters:**
- **Search by email**
- **Plan**: All plans / Paid (Builder+) / Free (no sub) / Builder / Studio / Enterprise

---

## User detail drawer

Click any user row to open the **User detail** drawer:

| Section | Contents |
|---------|---------|
| **Header** | Email, user ID, signed-up date, last sign-in |
| **Plans** | Current plan, signup plan |
| **Projects** | List of projects: name, slug, tier, created date |
| **Subscriptions** | Plan name, status, renewal date, cancel-scheduled flag |
| **Recent reports** | Last 20 reports: category badge, severity badge, status, created date |

---

## API

```bash
GET /v1/super-admin/metrics
GET /v1/super-admin/users?limit=100&search=<email>&plan=<plan>&cursor=   # the console asks for 100; default 50, max 200
GET /v1/super-admin/users/:userId
```

These endpoints are not available to project API keys; they require a signed-in
super-admin session. Other sessions get `404 NOT_FOUND`.

---

## Related pages

- [Organization members](/admin/teams): manage roles within your own org
- [Audit log](/admin/audit): action history per project
- [Billing](/admin/billing): subscription and plan detail
