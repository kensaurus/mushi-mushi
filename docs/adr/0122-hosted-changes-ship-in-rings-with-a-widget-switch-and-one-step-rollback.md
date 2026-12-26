# 0122. Hosted changes ship in rings, with a widget switch and a one-step rollback

Status: Accepted (2026-12-06). The owner said on 2026-12-05 that Mushi Mushi is a released
open-source product with public users, and that every release must protect their apps and
repositories. The owner delegated design and approval to the lead and its agents.
Date: 2026-12-06

Extends ADR [0092](0092-automatic-safety-stops.md) (kill switches) and ADR
[0062](0062-release-npm-packages-once-a-week.md)'s 2026-12-05 amendment (npm goes to `next` first).
Process for folds: ADR [0123](0123-a-fold-keeps-each-fix-as-its-own-commit.md).

## Context

On 2026-12-05 we measured how people reach Mushi (read-only queries and the npm and CDN APIs):

- The agents that write to repositories act only on the owner's 10 connected repos, in one
  organisation. 22 organisations and 18 projects exist; 2 organisations filed reports in
  the last 14 days.
- In the week to 12-03, npm counted about 1,000 downloads each for core, web, mcp and cli.
- The console hands out a script tag for `@mushi-mushi/web@1`. That URL floats on major 1,
  and jsDelivr caches it for 12 hours.
- `GET /v1/sdk/config` changes the live widget on customers' sites with no npm release.

Every merge to master therefore changed behaviour for every hosted app at once:

- The edge deploy's `/health` smoke printed a warning and passed on a non-200.
- No written way existed to put the previous code back. Supabase keeps no earlier
  function versions (community answer, Supabase discussion #40448), so rollback means
  redeploying an earlier commit.
- Nothing could stop the SDK on customers' sites. A bad web release ran until the npm tag
  moved and the CDN cache expired.

What we followed:

- Google SRE Workbook, ch. 16, *Canarying Releases*:
  - a canary is "a partial and time-limited deployment of a change … and its evaluation";
  - compare against a control in the same window, because before/after comparisons are
    confounded by time.
- Martin Fowler, *Feature Toggles*:
  - release toggles separate release from deployment and should live days, not months;
  - kill switches are ops toggles.
- DORA, *Working in small batches* (2025): AI-assisted change correlates with lower delivery
  stability, and smaller, staged changes counter it.

## Decision

1. **Rings.** Each app is in ring 1 (everyone, the default) or ring 0 (early access).
   - An owner or admin moves an app to ring 0 in Health > Safety stops > "Get Mushi changes
     first". The change has a reason and is audited (`project_settings.release_ring`,
     migration 20261206110000).
   - No app is moved by migration or by the operator. Ring 0 is a choice, like opting in to
     a beta.
2. **Release flags.** A change to how Mushi dispatches, holds, merges or reverts fixes, or to
   what the SDK config tells widgets, ships behind a named flag in
   `_shared/rollout-flags.ts`.
   - A flag has a stage:
     - `ring0`: on for ring 0 only;
     - `everyone`;
     - `off`: today's behaviour everywhere.
   - `_shared/rollout.ts` answers whether a flag is on for an app. Every read failure falls
     back to today's behaviour.
   - A flag stays in ring 0 for at least 24 hours. Then a reviewed PR moves it to everyone.
     That PR touches `rollout-flags.ts`, so it needs an upgrade note (decision 6).
   - The operator can pull a flag back to `off` without a deploy, in the console
     (`release_flags`).
   - A flag lives at most 30 days. `scripts/check-ring-flags.mjs` fails CI once a flag is past
     its `removeBy` date.
   - The first flags:
     - `public_reports_wait` (ADR 0075, 2026-12-06 amendment; for everyone since 2026-12-24);
     - `pairwise_screen_hold` (decision 7).
3. **Widget switch.** An owner or admin can turn the SDK widget off on the app's sites
   (Health > Safety stops > Widget on your sites), for every SDK version or for listed
   versions. The operator can do the same for every app.
   - `GET /v1/sdk/config` carries `paused: { versions }` only while the switch is on.
   - It fails open:
     - if the switch cannot be read, `paused` is left out;
     - the SDK acts only on a fresh config, never on a cached one;
     - a pause remembered on a device expires after 24 hours unless a fresh config confirms
       it.
   - A change reaches a site within about 6 minutes (`max-age=60`,
     `stale-while-revalidate=300`), on its next page load.
   - SDK versions older than the switch ignore it. For those, the npm tag is the lever.
   - The reason a person writes stays in the console. Anyone with the public SDK key can read
     the config, so the reason never goes into it.
4. **A deploy that breaks `/health` fails.** The edge deploy tries `/health` three times with
   backoff, then fails the job and names the runbook.
5. **One-step rollback.** `deploy-edge-functions.yml` and `deploy-admin.yml` take a `ref`
   input and deploy that commit.
   - `/health` reports the deployed commit, not the branch head (`MUSHI_DEPLOY_SHA`).
   - The repository variable `EDGE_DEPLOY_HOLD=true` keeps the nightly full deploy from
     undoing a rollback.
   - Steps and the rollback note every release PR carries:
     `docs/runbooks/rollback-hosted.md`.
6. **Upgrade notes are gated.** A PR that touches the paths that act on customers' apps,
   repositories or sites, or that sets a `project_settings` default, must add a What's new
   entry. The paths include merge, revert, autofix, quality gate, safety stops, SDK config
   and release flags.
   - The entry has an `upgrade` block:
     - what changes;
     - `safer`, `opt-in` or `unchanged` for existing apps;
     - how to turn it off.
   - Instead, the PR body can say why no note is needed:
     `Behaviour note: none - <why>`.
   - The check is `scripts/check-behaviour-change-note.mjs`, run as a step of the existing
     Changeset coverage job.
7. **Screens holds ask a side-by-side question.** Behind `pairwise_screen_hold`, a page whose
   score fell past the hold line is also compared base against head, side by side, 3 times,
   with the order swapped. The judgments are tied to the head commit.
   - It holds when the comparison agrees the old screen was better.
   - When the comparison disagrees, the page is "Not conclusive", which is never a pass.
   - Built 2026-12-06, stage `ring0`. The ci-sync sweep asks the looks
     (`screen-pairwise-db.ts`), at most 2 pages a tick, with the page scorer's keys and models. It stores the
     votes on the head page row (`ux_surfaces.pairwise`). A look that could not be asked is
     stored as failed and is not asked again.
   - While a look is pending, the Mushi check stays in progress for up to 3 hours after the
     capture, and the fix's stored verdict is not reused.
   - Past 3 hours with no look, the check finishes neutral: "Screens not compared (timed out)".
     That is an advisory Not checked: never a pass, never a hold, and it never stops a merge
     (lead, 2026-12-05). Any other Not checked page keeps its weight.
   - A Mushi fix has no such timeout: it always waits for a person (lead, 2026-12-05). Past 3 hours
     its row says "Screens not compared — check the screens yourself before approving"; a look
     that failed or did not agree says so in the same plain words. It stays in Needs you until
     someone decides; the sweep's 48 hour window does not take it out of the queue.

8. **A permission change names the tables it reaches.** The Mushi check
   on a pull request (ADR 0116; for every app since 2026-12-24, before that behind
   `rls_blast_radius`) reads its SQL files for grants, revokes, policies, row
   level security, functions, views, dropped columns and tables. It lists the policies on
   *other* tables that read what changed, and holds until a person checks them and overrides.
   - The policies come from the app's last Security scan (`summary.policyRefs`, read-only
     catalog). Mushi never switches roles or runs a probe on a customer's database.
   - No scan from the last 14 days: Not checked, never a pass. It is a setup gap (ADR 0116,
     decision 3): the check links to Security and the pull request does not wait. A scan that
     could not be read still blocks.
   - Limits: policy expressions are read up to 400 characters, and only the public schema.
   - Amended 2026-12-25: the item reads `DO` blocks through the reader it shares with Migrations
     (0127, decision 1). When a statement names its object only when it runs, the item is Not checked,
     and it waits for a person. It is a note only when the statement can neither open nor take away
     access: a grant or a new policy for `service_role` alone, row level security turned on, or a
     function's `search_path`. A file not read to its end is Not checked too. Neither is a setup gap.
     A change to a schema, a sequence, a type, a role or another schema's tables is named as one the
     scan does not cover. It is Not checked when it opens data whatever the policies say: `BYPASSRLS`
     or `SUPERUSER`, a role granted to `anon`, `authenticated` or `PUBLIC`, or more than `USAGE` on a
     schema or a sequence for `anon` or `PUBLIC`.

9. **Change failure rate per model.** Health > Safety shows, per model and report source, the
   fixes that shipped in the last 30 days (ADR 0119 `shipped_at`) and how many had a
   `fix_regressions` row within 7 days (DORA's change failure rate). Fixes still in their
   7-day watch are left out of the rate. A fix a batch changed counts under "changed in a
   batch", not its model. It is read-only: it does not demote a model yet (ADR 0102's record
   does that). Not covered yet: a new Sentry issue on a file the fix touched.

## Rejected

- **Putting the owner's apps in ring 0 by migration.** That changes customer settings
  without the owner's click. The owner's apps join through the console like anyone else's.
- **Hosting a canary copy of the edge functions.** A second deployment doubles the 5 MB
  upload work and the deploy minutes. Per-app flags give the same partial exposure on one
  deployment.
- **A widget switch that fails closed.** A Mushi outage would then remove every customer's
  widget.
- **Per-version targeting on the server.** The config is cached per URL in browsers. The SDK
  compares its own version against the list instead.

## Consequences

- Behaviour changes now take at least a day to reach every app, plus a second PR.
- The console's Safety stops page gains three sections: Widget on your sites, Early access
  to Mushi changes, and (operator only) the flag stages.
- Two migrations, both additive: 20261206100000 (widget switch) and 20261206110000 (rings).
- Not covered:
  - self-host images (still published on promotion, ADR 0062 amendment);
  - SDKs other than web (React Native, Flutter and the native SDKs do not read `paused`
    yet).

## Amendment 2026-12-05: web SDK size budget

The widget switch adds about 560 B to the web SDK's core bundle (95.57 kB without it, 96.13 kB
with it, gzipped, measured on the release 6 build). The "Core SDK bundle (minified + gzipped)"
budget in `packages/web/package.json` moves from 96 kB to 96.5 kB so this safety control ships.
It is temporary: release 7 removes at least 560 B of unused code from the core bundle and puts
the budget back to 96 kB, recording the sizes before and after. Moving code into on-demand chunks
to pass the budget does not count (it shrinks the measured file, not what a page downloads).

Release 7 (2026-12-07): the budget is back to 96 kB. The core bundle went from 96.13 kB to 95.66 kB
gzipped (size-limit, same build), 470 B less, by removing code nothing runs:
- seven built-in locale strings the widget never shows, in all five languages: `widget.title`,
  `widget.submit`, `widget.submitted`, `widget.error`, `step3.elementButton`,
  `assistant.hubDescription` and `flows.featureRequest.label`. Their keys stay in `MushiLocale`,
  optional and `@deprecated`, so code that sets or reads them still compiles; `getLocale()` no
  longer returns these strings;
- `tierColor` on the widget's internal render context, which no renderer reads.
That is 90 B short of the 560 B planned above. The rest of the bundle that nothing reads inside the
SDK is public API (`Mushi.diagnose`, `MushiWidget.clearAssistantTranscript`, the theme tokens the
console preview uses) and stays. The 96 kB budget holds with 340 B to spare.

## Amendment (2026-12-07): some flags are for the owner's apps only

Any app's owner or admin can choose "Get Mushi changes first", so ring 0 is early access, not the
Mushi owner's own apps. On 2026-12-07 one of 10 ring-0 apps belonged to another account.

- A flag with `ownerOnly: true` reaches, in ring 0, only apps a Mushi operator owns
  (`isOperatorProject`, which fails closed). `releaseFlagOn` enforces it for every reader.
- Use it for a change that can spend Mushi's money, send data somewhere new, or merge, close or push
  by itself. At the time: `ask_continues_pr`, `outside_fix_pr_adopt`, `pairwise_screen_hold` and
  `scan_closes_advisory` (the dependency scan closes and reopens known-hole reports; R11, 2026-12-07).
- Safety stops does not list such a flag on another account's app until it is for everyone.
- Next: every flag states its audience, and a test requires it.

## Amendment (2026-12-24): a second list for features that stay with the operators

Decision 2 gives a flag two ways out in 30 days: to everyone, or deleted. Some features fit
neither. They work, but nothing yet shows that they act rightly on live work. A date that turns CI
red forces a guess about them.

- **The rule.** What only holds, shows or protects may go to everyone. What lets something through,
  spends money, writes or closes by itself stays with the operators until it has done so rightly on
  live work.
- **The list.** Such a feature moves from `_shared/rollout-flags.ts` to `_shared/operator-flags.ts`.
  Each entry says why it stays and what would open it to everyone. It has no end date, and
  `scripts/check-ring-flags.mjs` checks only that both texts are there and that no name is on both
  lists.
- **Reach.** Ring 0 and an operator's app, both. Being on the list is the rule, so there is no field
  to forget.
- **The switch.** The operator turns one off, or back on, without a deploy, as before
  (`release_flags`, Health > Safety stops). A row can not open one to everyone: the route refuses it
  and `releaseFlagOn` ignores it. That step is a reviewed PR that deletes the entry and its branch.
- **The first list** (17): `ask_continues_pr`, `attention_budget`, `bug_guard_registry`, `fix_guard_gate`,
  `fix_role_router`, `guard_recurrence_link`, `held_prs_do_not_count`, `low_risk_holds_to_agent`,
  `outside_fix_pr_adopt`, `override_carry_forward`, `pairwise_screen_hold`, `pr_check_api_contract`,
  `pr_check_bug_guards`, `scan_closes_advisory`, `screens_explore`, `starting_point` and
  `verdict_auto_close`. `ebt_v1` joined it the same day.
- A release flag is unchanged: ring 0 first, everyone within 30 days, then flag and old branch are
  deleted.
