# All apps: every app you run, on one page

Source: https://kensaur.us/mushi-mushi/docs/admin/portfolio

---
title: "All apps: every app you run, on one page"
description: Run several apps? The All apps page in Mushi Mushi shows which one needs you first, with its open bugs and risks, and fixes that apply to many apps.
---

# All apps

You run several apps and want to know which one needs you today. This page names the
one to start with, then the others that need you, worst first.

**Route:** `/portfolio` (sidebar: **Home › All apps**, always listed; formerly Apps, and before that Portfolio. Also from the team switcher: **All this team's apps**)

All apps has view tabs under its title: **All apps** (this page), [Overview](/admin/overview)
(`?view=apps`), [User activity](/admin/activity) (`?view=users`), **Users & funnels**
(`?view=funnels`) and [Weekly insights](/admin/intelligence) (`?view=insights`). They
were Home's tabs until November 2026; old `/dashboard?view=…` links open them here.

> **Scenario:** You run five apps. One has an old Mushi Mushi SDK, two have the same
> oversized-file finding, and one never got Sentry set up. You want to see all
> of that in one place and fix each problem once, not five times.

Mushi Mushi only **reads** your apps here. The page builds on each app's [Recipe](/concepts/app-recipe).

---

## What you see

The page has six tabs. Each has its own address (`/portfolio?tab=spend`), so you can link to one.

| Tab | What is on it |
|-----|---------------|
| **All apps** | The apps table or cards, and **Fix once** |
| **Releases** | Releases, the funnel across apps and the CI runners summary |
| **Payments** | Payments across apps |
| **Spend & accounts** | Spend per app, accounts and resilience, shared resources and connected sources |
| **Break-even** | How many paying customers each app needs to cover what it costs. See [Break-even per app](#break-even-per-app). |
| **Digest** | The daily digest |

The page covers every app, whichever one is selected.
Its **Apps with work waiting** tile counts apps, not bugs: "Needs you" on Home counts bugs.

On the first tab, Kenji's note names the app to start with and what is wrong with it, with a button
that opens it. Below it, the apps that need you come one line each, worst first, each
with one number and one action. Point at one to light the same app everywhere on the
page. Click to pin it; Escape clears it.

On the **All apps** tab, switch between **Table** and **Cards**, and sort **Worst first** or
**A to Z**. The table has one row per app and one column per signal. A darker cell is worse.

| Column | What it shows |
|--------|---------------|
| **Open bugs** | Open bugs, by the same rule as Home and Bugs: no machine guesses, test reports or the sample bug. A count cut short ends in `+`. |
| **Risks** | Open risks from the daily checks. |
| **SDK** | The Mushi Mushi SDK against its latest release. |
| **Release age** | Days since the latest release shipped. Darkest at 60 days. |
| **CI fails today** | CI job failures since midnight UTC. A lost machine or an expired queue is not counted. |
| **Last check-in** | When the SDK last called Mushi Mushi: live under 1 hour, quiet up to 7 days, then silent. |

A hatched cell means no data. It never means 0.

| Section | What it means |
|---------|---------------|
| **Cards** | One per app: the worst recipe state, open reports, the latest release, the Mushi Mushi SDK against the latest version, and the hole checks. |
| **Hole checks** | "Not checked yet" means Mushi Mushi has not looked. It is never a pass. The checks that read your repo come from one step in your existing CI job: see [One CI step for both checks](/sdks/cli#one-ci-step-for-both-checks). |
| **Fix once** | A problem open in two or more apps. Copy the prompt into your editor to fix it in every repo. |
| **Mushi Mushi SDK versions** | Apps behind the latest release of the same package, and apps that never reported. |
| **Missing setups** | An integration most of your other apps have and this one does not. |

In **Advanced** mode each card also shows Mushi Mushi's own AI spend for that app over 30 days and its monthly budget.

### When something could not be read

If Mushi Mushi cannot read part of the page (the AI spend, the caps, the releases,
the SDK versions, which integrations each app has), a callout at the top names
it and the affected cells read **Could not read**. They never fall back to
`$0`, "Not set", "None yet" or "no missing setups". When there are more rows
than Mushi Mushi reads in one go, the total is marked as a lower bound ("at least
$12.40", "40+").

Below the cards:

| Section | What it means |
|---------|---------------|
| **Across your apps** | Problems only visible across apps: a deep link or "more apps" link that no longer opens, a shared login that does not allow one app's domain, apps sharing purchases on different Stripe accounts, many apps posting to one channel, CI cost in two repos. See [One login across your apps](../concepts/shared-login). |
| **Funnel across apps** | One funnel run on every app: the same event names, in the same order, within the same window. Owners and admins pick the steps. An app with product events off, or with no events yet, says so instead of 0%. |
| **Releases** | For each phone app: the version on sale in the App Store and on Google Play, a newer version with its state (for example in review, rejected or rolling out), and how old that reading is. A store that could not be read says "Not checked". Below it: native changes waiting for a store build, and JS-only changes that can ship as an over-the-air update. It suggests one store release per app to save CI minutes. Your own CI builds and submits. |
| **Spend per app** | What each app cost over 30 days, from every source Mushi Mushi can read. See [Spend per app](#spend-per-app). |
| **Daily digest** | One message a day across all apps. Off until an owner picks where it goes: an app's Slack channel, Discord or Teams webhook, or Telegram chats, email, or push. Once a week (Monday by default) it adds each app's signups and activations. When there were more reports, AI calls or findings than it reads, it says which numbers are lower bounds. See [Daily digest](#daily-digest). |
| **Shared between apps** | Domains, store apps, Supabase projects and channels two or more apps use. Owners and admins can import what no recipe or source declares from a CSV with the columns `kind, external_id, project` and an optional `role`; each refused row is listed with its line number, and a file is capped at 500 rows and 256 KB. |
| **Accounts and resilience** | Every account your apps depend on (Apple, Google Play, AWS, Supabase, Vercel, your registrar, Stripe…): the owner email, whether 2FA is on, how many people can get in, a recovery contact, and auto-renew for the registrar and each domain. See below. |
| **Payments across apps** | For each RevenueCat project: per app, what it sells (entitlements, offerings, packages, products and their store state) and why a purchase would fail, each with its fix. RevenueCat's headline numbers are shown as context only. A fix with an approved action can be asked for; it runs only after an owner approves it. See the [operator guide](https://github.com/kensaurus/mushi-mushi/blob/master/docs/operators/monetization.md). |
| **Connected sources** | App Store Connect, Google Play, AI spend, RevenueCat or your own endpoint. Read-only by default. |

---

## Spend per app

One row per app, 30 days, one column per source:

| Column | Where it comes from |
|--------|---------------------|
| **Mushi Mushi AI** | Mushi Mushi's own AI calls for that app (diagnoses, fixes, store review). |
| **AI provider** | Your own OpenAI or Anthropic bill, from the **AI provider spend** source. An app counts only once it is bound to its OpenAI project or Anthropic workspace. |
| **CI (est.)** | GitHub Actions minutes as money: estimated billable minutes × $0.006, GitHub's Linux price. macOS minutes count 10× and Windows 2×. Public repositories are free, so this is the list price, not your bill. |
| **Supabase** | Supabase bills you import, with egress, invocations and other usage. Mushi Mushi reads Supabase read-only and cannot see billing. |
| **Other bills** | Vercel, AWS and other bills you import. |

A source that could not be read says **Couldn't read** and is left out of the
total; the total then ends in `+` because it is a floor. **Not connected**
means there is nothing to read yet. Neither one ever shows as $0.

**Import a bill** (owners and admins) takes a CSV:

- a **FOCUS** export, which both Vercel and AWS Data Exports offer;
- an **AWS Cost and Usage Report** (legacy or 2.0 column names);
- or any CSV with a `date` (YYYY-MM-DD), a `service` and a `cost` column, plus
  optional `quantity`, `unit`, `currency` and `app` columns.

Pick the app the bill belongs to, or let each row's `app` column (or an `app`
or `project` tag) name the app by its name or slug. Rows in another currency
than USD, with a date that is not YYYY-MM-DD, or naming no app of yours are
skipped, and the first few are explained. Importing the same bill again
replaces those days instead of adding to them: each day belongs to the newest
import that has it. **Remove** takes an import out and gives its days back to
the next newest import that has them, so removing a corrected bill brings the
earlier figures back. It says how many rows left the ledger and how many went
back. The file limit is 5 MB: export daily rather than hourly rows.

The ledger shows each member only the apps they can see. An import for one app
is listed to that app's members; an import matched by an `app` column is
listed to the team.

## Break-even per app

**Tab:** `/portfolio?tab=break-even`. One row per app:

| Column | What it means |
|--------|---------------|
| **Monthly cost** | What the app costs a month. **est.** and a confidence (high, medium, low) mark a figure that is not all measured or billed. |
| **Paying now** | Active paying customers from RevenueCat or Stripe. **Not connected** when neither is set up, never 0; **How?** names the source to connect (RevenueCat for store sales, Stripe for web sales) and links to Connected sources. **Shared** when several apps sell through one RevenueCat project and RevenueCat cannot say which app a subscriber belongs to. |
| **Target payers** | ⌈monthly cost ÷ (net price per payer − variable cost per payer)⌉. A target on the **assumed** price is marked. **Never at this price** when each payer costs more than they bring. A one-time price counts **sales a month** instead. **Not sold** for an app you marked as not sold. |
| **Progress** | Paying now / target. |
| **Still uncovered** | Monthly cost − paying now × margin per payer. |
| **≈ Installs** | The payers still needed ÷ the download-to-paid conversion. The app's own measured conversion when RevenueCat reports new customers; otherwise the RevenueCat *State of Subscription Apps 2026* day-35 median for its category, labelled **benchmark**. |

Below the apps, **Team costs not tied to one app** lists shared lines (a plan no app claims a share of, spend with no app tag), and **Total** adds them to the apps. Targets cover each app's own cost; the team costs are part of what the team pays, not of any app's target.

**How?** opens every number's working: each cost line with its formula, inputs,
source, confidence and date; the lines a better source replaced; the price
arithmetic (store fee, Stripe fee); the payer sources; and the conversion used.
A Supabase line also names the project the app is bound to and when Mushi Mushi
last read it. If an app moved to a new project, **Wrong project? Change it in
the app's settings** opens **Settings → General → Supabase project** for that app, so the app
stops paying for the old one.

### Where the cost comes from

Each app's cost is a sum of lines. For each part of the cost the best line wins:

1. **Your figure**: an owner or admin's own number for that line (**Use my figure**).
2. **Bill**: an imported bill for that vendor (see [Import a bill](#spend-per-app)). It replaces every estimated line of the same vendor for that app.
3. **Measured**: lines the [cost importer](/operating/cost-importer) posts from your own accounts.
4. **Estimate**: what Mushi Mushi can work out on its own: its own AI spend for the app, your provider AI spend, CI minutes, one Supabase Pro plan per Supabase organization spread over its projects, the Sentry plan, the Apple Developer Program fee per App Store account, and RevenueCat's fee once the app's revenue passes RevenueCat's free threshold. A shared plan is split across the apps that use it, and the split is shown.

Sources are labelled **Measured**, **Bill**, **Your figure**, **List price** (the vendor's public price, with the page and the date it was read), **From the repo** and **Assumption** (a guess until something measured replaces it).

### Price per payer

Each app's prices come from, in order:

1. **A bound connector**: the products in the RevenueCat current offering, or
   the list prices of the app's Stripe products. A RevenueCat project shared by
   several apps is matched to each app by its Play Store package name, never
   guessed.
2. **Your figure**: the prices you enter under **How?** (amount, currency,
   monthly, yearly, lifetime or pack). JPY prices are converted at the
   [Federal Reserve H.10](https://www.federalreserve.gov/releases/h10/current/)
   rate on the date shown. While a connector reads a price, your figures are
   listed but not used.
3. **Assumed**: the median monthly price in RevenueCat's *State of Subscription
   Apps 2026* ($8), until a connector reads a price or you enter one. The card
   marks every target on an assumed price.

An app that sells nothing (a free app, a portal) can be marked **not sold**
under **How?**. Its cost still counts in the team total, and it has no price,
no target and no gap.

The arithmetic uses the monthly price, else the yearly one (÷ 12), else a
lifetime unlock, else the smallest pack. The others are listed.

**One-time prices** (a lifetime unlock or a credit pack) have no subscribers, so
their target is **sales a month**: each sale's net counts once against the month
it lands in. For a lifetime unlock the card shows the payback, how many months
of one buyer's AI use a sale covers. A credit pack buys AI use whose cost is not
counted yet; the card says so, because the real margin is lower than the
arithmetic shows.

Fees, read from each vendor's page on the date shown:

| Channel | Fee |
|---------|-----|
| App Store | 15% (App Store Small Business Program) |
| Google Play | 15% for subscriptions (10% service fee + 5% billing fee in Japan, from 2026-09-30) |
| Stripe (Japan) | 3.6% per card payment, +2% when currency conversion is needed |

### Calibration

Enter your own estimate of what the team pays a month. The card labels it
**your figure (estimate)**, not a bill, and shows the rest as **not yet
imported**, naming every vendor with a cost line but no imported bill. A vendor
with no line at all is in that figure too. Import their bills to shrink it.
**Team costs not tied to one app** is a different thing: real lines that belong
to no single app.

### A Supabase project shared by several apps

Set each app's **table prefixes** under **How?** (for example `app_`). The
project's cost is then split by the share of tables each app's prefixes match,
and the tables no app claims stay under **Team costs not tied to one app**. The
[cost importer](/operating/cost-importer) splits by bytes instead, which is
more exact.

Without prefixes, a line carries the whole project and reads **share
overstated**. The card lists what to set to fix it. A share measured by
prefixes is shown as measured, however large it is. A shared project counts once in the team
total, and is never divided by the number of apps.

### Stripe

To count Stripe payers, add a **Stripe** connected source with a restricted
key (Stripe Dashboard → Developers → API keys → **Create restricted key**) that
has **Read** on Products, Prices, Subscriptions and Checkout Sessions and
nothing else. Name each app with an `app` metadata key on its Stripe prices or
products, and bind the app with that value. Mushi Mushi refuses a secret key
(`sk_…`). It keeps counts per app and your products' list prices, so the
break-even price comes from Stripe. It keeps no customers, payment amounts or
cards. A product with metadata `kind: pack` sells a credit pack.

### Measured lines from your own accounts

**Run the cost importer**, below the table, creates a key for the
[cost importer](/operating/cost-importer) (shown once, revocable under
**Editor agents → Setup → Account keys**) and shows the commands with your team id filled in.

Owners and admins edit prices, table prefixes, figures and the estimate;
members read.

## Daily digest

The digest goes to the places an owner or admin picks. Slack, Discord, Teams
and Telegram each reuse one app's existing connection from
[Integrations](./integrations): its Slack channel, its Discord or Teams
webhook, or the Telegram chats bound to its bot. Nothing new to set up.

On the weekday you pick (Monday by default, in UTC; or never), each app gets
one more line: how many people did the first step of the
[team funnel](#what-you-see) in the last 7 days, and how many of them reached
its last step. An app with product events off gets no line; a funnel that
could not be read says so instead of showing zero. Without a team funnel there
are no weekly lines.

## Accounts and resilience

Losing the only login to your Apple, Google Play or registrar account can end
every app on it. This register keeps, for each account, who owns it and who
else can get in. It holds **names and contacts only**: never passwords, keys or
recovery codes, and anything shaped like a key is refused. Everything in it is
what you declare; Mushi Mushi cannot see a provider's own 2FA or renewal settings.

Two checks run on it, and their findings also appear under **Across your apps**:

| Check | When it fires |
|-------|---------------|
| `account_single_owner` | One person can sign in and no recovery contact is recorded. The fix names where that provider lets you add a second owner. |
| `registrar_autorenew_off` | Auto-renew is declared off for a registrar account or a domain. |

**Download as Markdown** saves the whole register as a file to keep offline or
hand to someone you trust. Owners and admins can change the register; other
members can read it.

---

## From your editor

The MCP tools `get_portfolio` and `list_portfolio_findings` return the same
data. They need an **account-level** key (Editor agents → Setup); a key bound to one
project cannot read its sibling apps. Both return `readErrors`, and each card
an `unreadable` list: a part named there is unknown, not empty.

`get_release_calendar` returns the release calendar: what is live per app, the
merged fixes waiting to ship, and a suggested batch to release now versus next.

The same account-level key can also change the team's funnel definition
(`PUT /v1/admin/orgs/:orgId/funnel`) and import shared resources from a CSV
(`POST /v1/ingest/recipe/csv`), with the `mcp:write` scope. Both still need the
key's owner to be a team owner or admin.

## Who can see it

Members of the team see the team's apps they can reach. A member of another
team gets a 403.
