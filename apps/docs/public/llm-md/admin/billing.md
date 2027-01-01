# Billing

Source: https://kensaur.us/mushi-mushi/docs/admin/billing

---
title: Billing
description: The Billing view shows your Mushi Mushi plan, diagnosis quota, usage alerts at 50% and 80%, your projected bill and your spend cap.
---

# Billing

**Route:** `/team?view=billing` (Team → **Billing**; the old `/billing` link opens it)

> **Scenario:** It's the 20th of the month. You get an email at 50% of your diagnosis quota, then again at 80%. You want to know when you'll hit the wall, what your projected bill is, and how to cap spend, without logging into Stripe.

A diagnosis is one completed plain-English root cause — the moment Mushi Mushi finishes reading a report and can hand your editor a paste-ready fix prompt. Noise filtered out or duplicate reports collapsed to one row do not count. You pay for comprehension, not volume.

Everything you need to manage your Mushi Mushi subscription is in this view, on three tabs: **Summary** (your plan, usage, spend cap and invoices), **Plans** (plan comparison) and **Support** (open a ticket).

---

## Reading your usage card

A plan covers your whole team, so each team has one panel, with its apps listed inside. The key element is the **usage bar**:

```
Diagnoses used: ████████░░░░  85%  (850 / 1,000)
```

Below the bar you will see:

| Element | What it tells you |
|---|---|
| **Forecast chip** | At current pace, when you'll hit your included quota, or "Quota resets in N days" |
| **Projected cost** | Estimated monthly bill at current pace: the base price plus extra diagnoses, never more than the spend cap on top of the base (paid monthly plans; never shown for a team that pays nothing) |

**When does it reset?** On a paid monthly plan the included diagnoses and the spend cap count over your billing period, from the day your plan renews, the same period Stripe bills. Free and annual plans count the calendar month (UTC).

**What happens at 100%?**

- **Free:** New reports are captured but **not diagnosed** until the period resets. A free project with its own Anthropic or OpenAI key is not capped.
- **Builder / Studio (monthly):** Overage continues ($0.03 a diagnosis on both) until your **spend cap** pauses Stage-2 classification. No reports are lost.
- **Builder / Studio (annual):** No overage. Stage-2 classification pauses at the included diagnoses until the next calendar month. No reports are lost.

**What happens to the reports that waited?** Mushi Mushi diagnoses them by itself, oldest first, as far as your plan's included diagnoses reach: after an upgrade, or when the count starts again. Past that they keep waiting, so old reports never add to your bill by themselves. Two things start them anyway: raising the spend cap in the same billing period, for the reports the cap stopped, and **Re-run diagnosis** on a report, which counts as an extra diagnosis.

### Usage breakdown

| Meter | What it measures |
|--------|-----------------|
| **Diagnoses** | Completed Stage-2 classifications this billing period, against the plan's allowance |
| **Reports** | Reports received this period (no report limit on current plans) |
| **Seats** | Members plus pending invitations, against the plan's seats |
| **Spend cap** | On paid monthly plans, your USD ceiling on extra charges. Free and annual plans show **Extra charges: None** |
| **Fixes merged** | Fix PRs from Mushi Mushi merged this period, from any agent |

If a payment fails, a banner gives the amount, the date it was due and when Stripe tries again. Stripe retries for 14 days; after that the team moves to Free limits until it is paid. A scheduled cancellation names the day the plan ends. Billing shows no AI cost: what your own AI key spent is on **AI spend**.

Each app has its own row with a **30-day sparkline** of its daily report volume, useful for spotting a spike that will push diagnoses over quota.

---

## Spend cap and usage alerts

In your team's panel you can set:

1. **Monthly spend cap (USD)**, one for the team, paid monthly plans only: override the plan default ($50 Builder, $200 Studio). It caps extra charges on top of the base price, and diagnoses pause at the cap. Free and annual plans have no extra charges, so they have no cap.
2. **Alert email**, on each app's row: where notices about that app go (its AI budget and its safety stops). Without one they go to the app's owner. The mail at 50%, 80% and 100% of the team's diagnoses goes to one address: one set here, or the team owner's.

Both settings save immediately via the Billing API. Leave the cap blank to revert to the plan default; leave the email blank to use the owner's address.

  Only owners and admins can change these. Alerts are deduplicated: at most **one email per threshold per period**. The usage-alerts cron runs hourly.

---

## Apps on your plan

A plan sets how many apps your team watches: **Free 3, Builder 3, Studio 10, Enterprise no limit**. Creating one more app than the plan allows stops with a message that names your plan, how many apps the team has, and the plan that fits, plus a **See plans** button that opens the Plans tab. Apps you already have keep working.

The **Plans** tab compares Free, Builder, Studio and Enterprise by apps, diagnoses, overage and history, and shows whether your team's apps and this period's diagnoses fit each plan.

## Upgrading your plan

1. Click **Upgrade team** in your team's panel.
2. Pick **Monthly** or **Annual** (about two months free), then **Select** the plan you want
   (Builder $29/month or $290/year; Studio $79/month or $790/year).
3. Complete payment in **Stripe Checkout**.
4. Stripe sends you back to Billing. A message stays at the top until you close it and names the new plan as soon as Stripe confirms the payment. If you leave checkout without paying, it says you were not charged.

## Changing plan

A project that already pays switches in the console, not in Checkout:

1. Click **Change team plan** in your team's panel.
2. Choose Builder or Studio, monthly or annual. The current choice shows as **Current plan**.
3. The dialog shows what Stripe charges now (or credits) for the prorated difference. Click **Confirm change**.

The change applies immediately. Moving between monthly and annual starts a new billing period that day. If the card is declined, nothing changes. Annual plans have no overage and stop at the included diagnoses each month. Enterprise is arranged with our team: use **Contact us** on the Plans tab.

---

## Managing payment and invoices

Click **Manage** to open the **Stripe Billing Portal**. Plan changes happen in **Change team plan** above; Stripe's portal cannot switch a subscription that has metered usage. Use the portal for:

- Updating your credit card
- Viewing upcoming invoices
- Cancelling a subscription
- Downloading invoice PDFs

The **Invoices table** on this page shows recent hosted invoice links.

---

## CLI parity

```bash
npx mushi-mushi usage              # diagnoses used / limit this period
npx mushi-mushi billing status     # plan, usage, cap, overage rate
npx mushi-mushi billing cap        # show current spend cap
npx mushi-mushi billing cap 100    # set $100/mo hard cap
npx mushi-mushi billing cap 0      # a fixed bill: diagnoses pause at the included amount
npx mushi-mushi billing cap default  # back to the plan default
```

The cap covers the whole team. In a team with more than one app, set it in the console or with an [account key](/admin/mcp-auth): a key made for one app is refused.

---

## Related docs

- [Public pricing](/pricing): plan table, estimator, example bills, FAQ
- [Self-hosting](/self-hosting): unlimited diagnoses with your own LLM key
- [Team](/admin/team): the page this view belongs to
