<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0146. Tester payouts need a person, and a gift card needs a budget

Status: Proposed (2026-12-17). Written by an agent from the lead's decisions on the owner's fifth review of
the console, after audits2 read the tester payout code.
Date: 2026-12-17
Serves promise: N6 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Builds on: ADR [0144](0144-letting-agents-do-more-needs-a-persons-check.md)

## Context

A tester's submission is reviewed in the console: accepted pays up to 2,500 points, informative half that,
duplicate and spam pay nothing but move the tester's reputation (+2, −10). The review route checked who
could see the app, not who was reviewing, so an AI agent's own account could pay a tester or mark a real
person as a spammer.

Testers spend points only while `mushi_runtime_config.bounty_redemptions` is `on`. No route wrote it; it
was set by hand in SQL. A gift card is charged to an app's monthly gift-card budget
(`project_settings.marketplace_monthly_budget_usd`, default 0). The column says 0 means no budget, but
`check_marketplace_budget` read a cap of 0 as unlimited, and the redeem route skipped the check when it
could not tell which app to charge. Once redemption opened, an app with no budget would have paid gift
cards without limit. On 2026-12-17 redemption was off, no app had a budget, and nothing had been paid for
60 days.

## Decision

1. **Every review verdict refuses an AI agent's own account** (403 `AGENT_ACCOUNT`), duplicate and spam
   included: each changes a real person's standing.
2. **A paying verdict (accepted, informative) needs a fresh authenticator check bound to that one
   submission**, asked after every cheaper refusal and before any points move. There is no "saved, not
   verified" fallback: a reviewer with no authenticator is asked to add one. **Releasing a withheld
   payout** is the same act: it refuses an agent account and needs a check bound to that redemption.
3. **Opening redemption is an operator's, in the console** (`PUT /v1/admin/rewards/redemptions`), with
   the same check and no fallback. Closing it never asks. The route writes a verified mark first, and a
   database trigger (migration 20261218290000) refuses `bounty_redemptions = 'on'` unless a person's
   verified mark for it was written in the last five minutes, resting on that person's own proof claimed
   in the last five minutes for exactly this change. A hand-written UPDATE or INSERT, or a mark that reuses
   another decision's proof, cannot open it. A mark whose switch did not save is deleted.
4. **No budget, no gift card, per app, at the moment of paying.** A cap of 0, an app that cannot be told
   and a budget that cannot be read all refuse, in the redeem route and again in the gift-card worker,
   whatever the switch says. `check_marketplace_budget` reads a cap of 0 as closed.
5. **Raising an app's gift-card budget is a loosening** under ADR 0144: a fresh check bound to the new
   value, and a mark of who set it, with no "saved, not verified" fallback. Lowering it never asks.
6. **Before opening redemption, the owner turns on order approvals in the Tremendous dashboard**, so every
   gift-card order also waits for a person in Tremendous. That is the stop against anyone with database or
   secrets access, which nothing inside Mushi Mushi can be.

## How to lift the trigger on purpose

A person writes a migration that drops the trigger `mushi_runtime_config_redemption_guard` on
`public.mushi_runtime_config` and says why in its header. Nothing else turns it off. The console route
keeps working without it.

## Consequences

- An operator with no authenticator cannot open redemption or pay a tester until they add one.
- Agents may still read submissions and leave notes; a person decides every verdict.
- An app must set a monthly gift-card budget before any tester can be paid a gift card for it. Points-only
  rewards are unchanged.
- Mushi Mushi Pro credit redemptions (Stripe account credit, not cash) are held by the switch and by points
  a person approved, but by no budget.
- The console does not show the redemption switch or its mark yet; the route and the database are ready.

## Rejected

- **Checking the budget only when redemption is switched on.** The switch is global and budgets change
  later; checking at the moment of paying stays true when a budget is lowered to 0.
- **Keeping 0 as unlimited and adding a separate "closed" flag.** The column already says 0 is no budget;
  two meanings for one value is how this failed open.
