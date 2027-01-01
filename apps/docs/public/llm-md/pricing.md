# Pricing: Free, Builder, Studio and self-host

Source: https://kensaur.us/mushi-mushi/docs/pricing

---
title: "Pricing: Free, Builder, Studio and self-host"
description: Mushi Mushi pricing. Free for three apps and 300 AI bug diagnoses a month. Builder $29/mo for 1,000 diagnoses, Studio $79/mo for 10 apps. Free to self-host.
---

# Pricing

Free for three apps. You pay only when you want more diagnoses, longer history or more apps. A
**diagnosis** is one bug explained in plain English, and repeat reports of the
same bug count once.

Every plan includes the report button, the plain-English diagnosis and the fix
prompt. You don't need an AI key of your own, and the integrations (Sentry,
Slack, GitHub, Linear, Jira) work on every plan.

That is all most people need. The plan table, the limits and the details for
developers are below.

## All plans

A diagnosis is one completed plain-English root cause — the moment Mushi Mushi finishes reading a report and can hand your editor a paste-ready fix prompt. Noise filtered out or duplicate reports collapsed to one row do not count. You pay for comprehension, not volume.

A plan sets how many **apps** your team can have: three on Free and Builder, ten on Studio. Diagnoses are the allowance under it. Reports are always captured and are never billed.

**More than one app?** A plan belongs to your team. Upgrade from any app's card on the Billing page and every app in the team is on the plan: the diagnoses a month are shared by all of them, and so are the overage, the spend cap, the app limit, seats, history, plugins and the widget without a Mushi Mushi mark. Eight apps on Studio cost $79 a month, not eight times that.

**What Free can fix.** On Free you can ask for a fix pull request from the built-in fixer once GitHub is connected, send a bug to a Cursor cloud agent with your own Cursor key, and run fixes on your own computer with `mushi work`. Plugins from the Marketplace (PagerDuty, Zapier, Linear Sync, Sentry Mirror, and the Cursor plugin that starts a fix by itself on each new bug) work on Free too, and so do usage alerts. The Integrations page (Sentry, Slack, GitHub, Linear, Jira) works on every plan. Team invites need Studio.

  **Annual billing saves two months.** Pay for 10 months, get 12: Builder is $290 a year, Studio $790. Annual plans have no pay-as-you-go overage: they include the plan's diagnoses each month and pause new diagnoses at that limit. Pick annual at checkout, or switch an existing plan with **Change plan** on the Billing page. For Enterprise commits, contact us.

  **Overage is capped.** Builder and Studio include a default cap on overage spend ($50 and $200 a month, on top of the base fee). You can lower or raise it in the console. At the cap, Mushi Mushi pauses new diagnoses and says so, instead of sending a bigger invoice. Email alerts fire at **50%, 80%, and 100%** of your included diagnoses.

  **Free has a hard stop**, not a soft limit. At 300 diagnoses Mushi Mushi stops diagnosing new reports until the next calendar month. No card, no charge, no bill shock. The cap is for diagnoses on Mushi Mushi's AI key: a free project that adds its own Anthropic or OpenAI key is not capped.

**Details for developers**: what counts as a diagnosis, an estimator, example bills, your own AI key, and a comparison with Sentry

## What counts as a diagnosis

One diagnosis = one completed classification pass. Specifically:

- The report passes the fast noise filter (not spam or incomplete junk).
- It is not a duplicate of an existing group already classified this period.
- The classifier finishes and writes a plain-English root cause + severity + fix hint.

Under the hood that is a two-stage pipeline (Haiku fast-filter → Sonnet structured output). Classification, deduplication, knowledge-graph writes, and MCP tool calls are **not** counted separately: they are included in the per-diagnosis price. Fix PRs and agent runs are not counted as diagnoses. A diagnosis counts whichever key wrote it: adding your own AI key (see [below](#your-own-ai-key-and-the-self-host-path)) moves the AI vendor's bill to you, but does not add diagnoses to a paid plan. On Free, your own Anthropic or OpenAI key lifts the monthly cap.

**What does NOT count:**

- Reports filtered by the fast-filter (noise, spam, incomplete submissions).
- Reports deduplicated to an existing group (same broken button, same stack trace: they collapse, you only pay once).
- Inbound adapter events (Sentry alerts, Datadog webhooks) that don't complete a fresh diagnosis.
- MCP `get_fix_context` calls, fix dispatch, or any read-only operation.

## Pricing estimator

Use the slider below to model your bill. Toggle **Annual** to see the effective monthly base fee. When you hit a tier limit, the estimator suggests the next plan.

## Example bills

Monthly plans, default caps, for a billing period that lines up with the calendar month (overage metered on top of the base fee; the cap limits the overage, not the total):

```
Builder: $29 + min(max(0, diagnoses − 1,000) × $0.03, $50)
Studio:  $79 + min(max(0, diagnoses − 3,000) × $0.03, $200)
```

| Diagnoses / mo | Builder | Studio |
|---:|---:|---:|
| 100 | $29.00 | $79.00 |
| 500 | $29.00 | $79.00 |
| 1,000 | $29.00 | $79.00 |
| 1,500 | $44.00 | $79.00 |
| 2,000 | $59.00 | $79.00 |
| 3,000 | $79.00 *(cap)* | $79.00 |
| 5,000 | $79.00 *(cap)* | $139.00 |
| 8,000 | $79.00 *(cap)* | $229.00 |

The cap is checked per billing period: at the cap, new diagnoses pause until your plan renews. Builder reaches its default cap at about 2,667 diagnoses in a period, Studio at about 9,667. Reports past that point are kept, not diagnosed.

## Why apps, not reports?

Reports are noisy: one broken button can send fifty, and a busy week is hard to predict. The number of apps you ship is something you already know, and it grows with what you get out of Mushi Mushi. So a plan is sized by apps watched, diagnoses are a generous allowance under it, and reports are never billed at all.

## Why diagnoses, not events

Sentry meters errors. We meter diagnoses: one per plain-English root cause and paste-ready fix, a unit you can predict. Duplicate errors from the same broken button collapse to one diagnosis. You pay once.

## Your own AI key and the self-host path

No plan needs a key of your own. On every Cloud plan, Free included, you can add one under **Settings → AI keys**, and the rule is the same everywhere:

- **An Anthropic or OpenAI key** is used first for that app's AI work: the diagnosis, fix drafts, fix grading and the weekly summary. If your own keys fail, or you have added none, Mushi Mushi's keys are used, unless AI privacy is set to **Keep nothing**. You pay the vendor directly at list rate, and we never mark up tokens.
- **A diagnosis written on your own key still counts** against your plan's diagnoses.
- **The second AI that reviews each fix pull request** runs only on your own Anthropic or OpenAI key. Without one, that review is skipped.
- **A Cursor key** is what lets a Cursor cloud agent write fixes.

The full table is on [Bring-your-own-key](/security/byok).

When self-hosting, Mushi Mushi uses **your** keys for everything. For a sense of scale: on Mushi Mushi's own key, a diagnosis cost about $0.017–0.022 in LLM tokens over the 30 days to 2026-10-28, so 1,000 diagnoses is roughly $20. Fix PRs and reviews are extra and depend on the model you pick.

The self-host path is free, and always will be: [see the guide](/self-hosting).

## Compared to Sentry + Seer

For one developer, the price is about the same. What you get for it differs.

| | Sentry Team | Mushi Mushi Builder |
|---|---|---|
| Price | $26 / mo billed annually, $29 monthly | $29 / mo, or $290 a year |
| Made for | Errors, traces and releases: 50,000 errors included | Bugs your users report: 3 apps, 1,000 diagnoses a month |
| AI diagnosis | Seer, billed by use: $5 of credit included per billing cycle, then token cost plus 5% | Included, then $0.03 each up to a cap you set |
| AI on the free plan | No root cause analysis or fix generation | 300 diagnoses a month |
| People on the plan | Unlimited | 1 seat (Studio has 5) |
| Bugs with no error | User Feedback widget and Session Replay | Report button (shake on mobile) with a screenshot and logs, then a diagnosis of each report |
| In your editor | Sentry MCP server: issues and Seer analysis | Mushi Mushi MCP server: diagnosis, fix prompt and lessons |
| AI when you self-host | Not available | With your own AI key |

Sentry facts are from [sentry.io/pricing](https://sentry.io/pricing/), [its pricing docs](https://docs.sentry.io/pricing/), [its User Feedback docs](https://docs.sentry.io/platforms/javascript/user-feedback/) and [its self-hosted docs](https://develop.sentry.dev/self-hosted/), checked 2026-12-20. Sentry doesn't publish a price per Seer run, so we can't say how many runs $5 buys.

**Pick Sentry** for error tracking, tracing and release health, or when several people need access. **Pick Mushi Mushi** when your users tell you about bugs and you want each one explained, with a fix prompt ready for your editor. Many apps can use both: Mushi Mushi also takes in Sentry's errors. A diagnosis is an AI's reading and can be wrong; check it before you merge.

## Frequently asked questions

### What happens when I hit my diagnosis limit?

**Free:** New plain-English diagnoses pause until the next calendar month. Reports are still captured. A free project with its own Anthropic or OpenAI key does not pause.

**Builder / Studio (monthly):** You can keep diagnosing into overage until your **spend cap** stops new classification runs. Reports are never dropped.

**Builder / Studio (annual):** New diagnoses pause at the included amount until the next calendar month. Reports are never dropped. Switch to monthly (pay-as-you-go overage) or to Studio from **Change plan**.

### What happens when I add one app too many?

The console says how many apps your plan watches and how many your team has, and offers the plans. Nothing already running stops: your existing apps keep their reports and diagnoses. Move up a plan, or remove an app you no longer use.

### Can I use my own AI key on Free?

Yes. Bring-your-own-key works on every plan, Free included. Add an Anthropic, OpenAI or Cursor key under **Settings → AI keys**. Mushi Mushi then uses your Anthropic or OpenAI key first for the diagnosis and for fix drafts, and a Cursor key lets a Cursor cloud agent write fixes. On Free, a project with its own Anthropic or OpenAI key is not capped: the 300 a month is for diagnoses on Mushi Mushi's key. On a paid plan, a diagnosis on your own key still counts toward the plan.

### When does my quota reset?

**Paid monthly plans:** on the day your plan renews. If you subscribed on the 20th, the count starts again on the 20th.

**Free and annual plans:** on the 1st of each month (UTC).

### Can I change my spend cap?

Yes. Open **Billing → Spending cap** on any app's card. Set any USD cap on overage from $0–100,000 or clear it to use the plan default ($50 Builder, $200 Studio). The cap covers the whole team. Set it to **$0** for a fixed bill: diagnoses then pause at the included amount until your plan renews, and the team never pays more than the base fee. In the terminal it is `mushi billing cap 0`, and `mushi billing cap default` goes back to the plan default.

### Who receives usage alert emails?

By default, the **team owner**. Set another address under **Alert email** on an app's row in Billing. The mail goes to one address only, even when several apps have one. Alerts fire once per threshold (50%, 80%, 100%) of the team's diagnoses per billing month.

### Is usage per app or per team?

**Per team.** A plan belongs to the team: its diagnoses are one shared allowance for every app in the team, counted together, and the app limit, seats and spend cap are the team's too. So the most a team can be billed for a month on a monthly plan is the base fee plus the cap ($29 + $50 on Builder, $79 + $200 on Studio, at the default caps), however many apps it has.

### Can I downgrade mid-cycle?

Yes. Change plans in the console with **Change plan** on the Billing page (Builder ↔ Studio, monthly ↔ annual). An upgrade and a downgrade work the same way: the change applies immediately and is pro-rated, so unused time is credited and the new plan is charged for the rest of the period. Moving between monthly and annual starts a new billing period that day. To go back to Free, cancel: Stripe's customer portal (**Manage**) handles your card, invoices and cancellation.

**What happens to older reports?** A smaller plan keeps reports for less time: 30 days on Free (each app's first report stays up to 90), 90 on Builder, 180 on Studio. Reports older than that are deleted the night after the change, or the night after your paid period ends if you cancel. Billing shows how many that would be, with a button to download them first.

### Do annual plans include overage?

No. Annual plans include the plan's diagnoses every month (1,000 on Builder, 3,000 on Studio) and pause new diagnoses at that limit until the next month, so an annual invoice never grows. If you need more, switch to monthly for pay-as-you-go overage or upgrade to Studio from **Change plan**.

### What does Enterprise cost?

From $499 a month, billed annually: unlimited apps, SAML SSO on request, the SOC 2 readiness pack, Mushi Mushi run and supported in your own cloud account, and up to 365 days of history. Self-hosting it yourself is free on any plan. [Contact us](mailto:kensaurus@gmail.com?subject=Mushi%20Mushi%20Enterprise%20inquiry) for a quote.

### How do I estimate before signing up?

Use the interactive estimator above, or run `mushi billing status` after wiring the SDK: it shows diagnoses used, limit, and spend cap for the current period.

## Sign up free

Prefer the terminal? `npx mushi-mushi` runs the wizard: detect framework, install the SDK, write env vars, connect MCP. Then go [from a report to a fix](/quickstart/incident-loop), or [create your free account in the console](https://mushi.kensaur.us/signup?src=pricing-text).
