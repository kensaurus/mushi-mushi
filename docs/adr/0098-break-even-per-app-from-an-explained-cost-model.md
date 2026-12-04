# 0098. Break-even per app, from a cost model that shows its working

Status: Accepted 2026-12-02 by team-lead (Claude) under the owner's explicit
request ("fixed cost should be intelligently estimated and guessed based on
mathematical model, smart estimation from the code repo, and the infra and
architecture please. build everything."). Date: 2026-12-02

Related: the spend ledger (migration `20261003180000_spend_ledger.sql`,
`_shared/spend-ledger.ts`, the bill import), ADR
[0025](0025-portfolio-monetization-revenuecat-hub-own-ledger.md) (RevenueCat as
the payments hub; connectors read, and act only through approved actions), ADR [0077](0077-labels-are-a-dot-and-a-word-not-a-tinted-box.md)
and ADR [0078](0078-the-console-reads-at-14px-with-one-header-and-card-per-topic.md)
(console language), migration `20261202310000_break_even.sql`,
`_shared/break-even/{pricing,model,lines,derive}.ts`,
`api/routes/break-even.ts` (served by api-loop),
`_shared/connectors/stripe.ts`, `scripts/cost-import.mjs`,
`apps/admin/src/components/portfolio/BreakEvenCard.tsx`.

## Context

A team running several small apps wants one answer per app: how many paying
customers cover what this app costs, and how far it is from that. The spend
ledger already said what an app *spent* from the sources Mushi can read, but
it had no price, no payer count and no view of costs Mushi cannot see
(a shared database plan, a store's annual fee, a CDN bucket). A single
guessed "monthly cost" field would be wrong in a way nobody could check.

## Decision

- **The target is arithmetic, not a model output.**
  `target = ⌈monthly cost ÷ (net price per payer − variable cost per payer)⌉`.
  Net price takes the channel fee off the gross monthly price: App Store
  Small Business Program 15%, Google Play subscriptions 15% (10% service fee
  plus 5% billing fee under the Japan model from 2026-09-30), Stripe Japan
  3.6% plus 2% on the share that needs currency conversion. Each fee and
  benchmark is a `ListPrice` with the official page, a verbatim quote and the
  date it was read (`vendor-fees.ts`). A margin of zero or less is **Never at this
  price**, not an infinite target.
- **Cost is a set of explained lines.** Every line has a component, a vendor,
  a formula, its inputs, a source (`measured`, `bill`, `repo_derived`,
  `list_price`, `assumption`, `override`), a confidence, a date and, when a
  shared cost is split, the key, the fraction and the basis of the split. Per
  (app, component) the best line wins: the owner's figure, then an imported
  bill of that vendor (which supersedes every estimated line of the vendor for
  the app), then an importer line, then Mushi's own estimate; within a rank the
  newest. Superseded lines stay visible under **How?**.
- **Mushi estimates what it can without new credentials** (its own AI spend,
  provider AI spend, CI minutes, the Supabase plan per organization spread over
  its projects, the Sentry plan, the Apple Developer Program fee per App Store
  account, RevenueCat's fee above its free threshold), and labels each guess an
  assumption with low confidence.
- **Measurement happens on the owner's side.** `scripts/cost-import.mjs` reads
  Supabase, GitHub billing, Sentry stats, AWS Cost Explorer and the app's own
  usage table with the owner's credentials where they already live, and posts
  lines (`POST …/break-even/lines`) and real bills (the existing bill import).
  Mushi never holds AWS, GitHub or database credentials for this.
- **Paying customers are read, never assumed.** RevenueCat's active
  subscriptions, or the new read-only Stripe connector (counts per `app`
  metadata key; it refuses a secret key and keeps no customer data). Several
  apps in one RevenueCat project with subscribers are **Shared**, never an even
  split; with no source the cell says **Not connected**, never 0.
- **Installs needed** use the app's own new-customer conversion when RevenueCat
  reports it, else the RevenueCat *State of Subscription Apps 2026* day-35
  median for the app's category, labelled as a benchmark with its link.
- **Calibration.** The team may enter its own estimate of the monthly total.
  It is labelled **your figure (estimate)**, never a bill, and the residual
  reads **not yet imported**, naming every vendor with a cost line and no
  imported bill, so a cost the model misses is visible without calling the
  estimate a fact.
- **Price.** In order: a price a bound connector reads (RevenueCat's current
  offering, matched to the app by its Play Store package; Stripe's list prices
  for the app), then the prices an owner enters (USD, or JPY converted at a
  dated Federal Reserve rate), then an assumed median, labelled as assumed. A
  price never comes from another repository's private catalog. The arithmetic
  uses monthly, else yearly, else lifetime, else the smallest pack.
- **One-time prices** use a payback model: sales a month = ceil(cost ÷ net per
  sale); a lifetime unlock shows how many months of a buyer's use one sale
  covers; a pack's AI cost is flagged as not counted.
- **Shared Supabase project.** Split by each app's table prefixes (by bytes in
  the cost importer), never by the number of apps. Tables no app claims stay a
  team line. With nothing to split by, the line is labelled share overstated
  and the follow-up is listed. The team total counts a shared project once.
  (Amended 2026-12-04: a share of half the project or more was also labelled
  overstated; the owner asked that a measured share show as measured.)
- **Storage.** Four small tables (`break_even_app_inputs`,
  `break_even_org_inputs`, `cost_model_lines`, `cost_model_overrides`):
  members read their team's rows; writes go through the API as owner or admin
  (service role only). The routes live in api-loop behind the api proxy, so
  the size-capped `api` bundle does not grow.

## Rejected

- **One "monthly cost" number per app.** Nobody can tell a typo from a real
  cost, and it goes stale silently.
- **An even split of a shared RevenueCat project's subscribers.** It invents
  payers for an app that may have none.
- **Mushi holding AWS or GitHub billing credentials.** A bigger blast radius
  for a feature that only needs the totals; the owner's CI already has them.
- **A Stripe secret key.** It can move money; a restricted read-only key is
  enough.

## Consequences

- Estimates drift as vendor prices change: `vendor-fees.ts` and
  `scripts/lib/model-prices.mjs` carry read dates, and a re-read updates them.
- A cost the model does not know about shows up only through calibration.
- The owner's real figures live only in their team's rows, never in the
  repository, fixtures or CI logs.
