<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0140. An optimiser picks the model that plans, writes and reviews each fix

Status: Proposed (2026-12-15). The owner asked to "stop hard coding and go with what is
mathematically optimized" for the Cursor models that fix bugs, and asked whether GPT-6.3 Astra is too
expensive. Runs only on the operators' apps (`fix_role_router` in `operator-flags.ts`, ADR 0122).
**Amended the same day (below): a budgeted optimum.** The amendment replaces Decision §4 to §6 and
§9 to §10 where they differ: credit always has a price, the plan step runs only when it pays, and
spend-down runs through the optimiser.
Amends ADR [0030](0030-agent-pr-review-gate.md) (the review can run on Cursor credit; see its
amendment of the same date) and ADR [0028](0028-spend-down-expiring-agent-credits.md) /
[0109](0109-a-worker-routes-each-run-to-the-cursor-account-with-credit.md) (reads their meters; changes neither's pacing).
Date: 2026-12-15
Serves promise: N4 (displays agree with reality) and N6 (people keep their judgement), ADR [0131](0131-the-experience-promise-and-seven-promises.md)

## Context

- Every Cursor fix ran on one model an app saved (`project_settings.cursor_default_model`); on the
  operator's apps that was Grok 4.7 at its top effort. There was no plan step, and the review of the
  pull request ran on the app's paid OpenAI key.
- Our own 60-day outcomes: Grok 4.7 Cursor Cloud fixes passed CI and the review, or merged, about one
  time in 36; Claude Opus 5.5 five times in 23 by the same rule, none merged yet.
- Published evidence disagrees with that ranking. CursorBench 4.1 (BenchLM, 2026-12-15) ranks GPT-6.3
  Astra 67.7, Gemini 4 Neon 65.4, Opus 5.5 58.1, Grok 4.7 48.6. The Kodus code-review benchmark
  (2026-12-14, one run; resampling moved recall by about 20 points) has GPT-6.3 Astra at 58.8%
  recall and 74.2% precision, Opus 5.5 at 29.8% and 75.3%.
- Each Cursor account has two pools of included credit ("Cursor models" and "Other models"). With
  on-demand billing off, what is unused at the monthly reset is lost. On 2026-12-15 both of the
  operator's metered accounts were on pace to reach their reset with credit unused (the fuller one at
  76% of its "Cursor models" pool with about 2.9 points a day and 3.8 days left, cap 97).
- Cursor's API reports no usage per run (verified 2026-12-15: `GET /v1/agents/:id/runs/:runId` carries
  `durationMs`, no tokens or credit). The price catalog has no rows for Grok, Gemini, Composer or the
  Astra models. GET /v1/models lists 56 models whose parameter names differ (`reasoning` on GPT,
  `effort` on Claude Opus, `reasoning_effort` on Grok 4.7, Gemini and Sonnet).

## Decision

1. **Three roles per Cursor fix.** *Plan*: a read-only agent writes the root cause, the files, the
   steps, the test, and what would prove the plan wrong; it changes nothing. *Write*: the coding
   agent, with the plan in its prompt. *Review*: the AI review of the pull request.
2. **Nothing names a model in code.** Candidates for a role are the models GET /v1/models lists
   (cached a day in `model_router_catalog`) that have evidence for that role in
   `model_router_priors`, stored as published with its source, URL and date. A model runs with
   Cursor's own default variant, or with params a prior row names, and any params are checked against
   that model's live entry before they reach Cursor.
3. **Quality is a Beta posterior per (role, model).**
   - Skill: CursorBench share solved for plan and write; F1 of the review benchmark's precision P and
     recall R, 2PR/(P+R), for review (a reviewer that holds everything has recall without precision).
   - Prior mean μ: the skill, rescaled to our own level once 10 or more of our outcomes exist for the
     role: μ_m = skill_m × p̄ / s̄, where p̄ = (wins + 1)/(n + 2) over our outcomes and s̄ is the
     outcome-weighted mean skill of the models that produced them. The benchmark keeps the order; our
     data sets the level. Clamped to [0.0001, 0.995].
   - Weight w: each row's pseudo-count, clamped to [1, 20]: 10 for CursorBench, 6 for the single-run
     review benchmark. α = w·μ + wins, β = w·(1 − μ) + losses.
   - Our outcomes (`model_router_outcomes`, 60 days, Cursor Cloud only): a write wins when the fix
     merged, or its pull request passed CI and the review said merge; it loses when the run failed,
     ended without a pull request, the review said hold or fix first, CI failed, or the pull request
     closed unmerged; a pull request folded into another counts as neither. A plan takes its fix's
     outcome. A review wins when its verdict agreed with what happened (merge and merged; hold or
     fix first and closed unmerged). A close that Mushi Mushi's own policy or a fold decided is not
     counted for the review: it may have followed the verdict, so it is no evidence for it.
   - The pick draws θ ~ Beta(α, β) (Thompson sampling, seeded by attempt and role so a retried pick
     draws the same): new models get tried while their evidence is thin, and measured winners win.
4. **Cost per run**, one unit per pool: percent of the pool when runs have been measured and priced,
   else list-price dollars. List price is a published per-run cost for the role, else typical tokens
   for the role (stored rows) times the catalog price; a model the catalog does not price is
   *unknown*, never a made-up number. Measured: after each meter reading, the rise since the previous
   reading is shared among the routed runs on that account that ended in between, by run time. Other
   use of the account in the window lands on those runs too, so the measure is an upper bound. The
   prior is worth 3 measured runs.
5. **The price of credit, λ, per pool and account.** Pace r = used ÷ days since the cycle began
   (floored at a day); room h = cap − used (one point less with on-demand on); ρ = r × days left ÷ h.
   - ρ ≤ 1: the pool reaches its reset with credit unused, so λ = 0 and the pick maximises quality.
     This answers "isn't Astra expensive?": with expiring credit, an expensive model costs nothing
     extra.
   - ρ > 1: the pool must spend 1/ρ of its pace. λ is the Lagrange multiplier of "spend ≤ what is
     left": the smallest λ at which argmax over known-cost candidates of (μ − λ·c) costs at most
     c₀/ρ, c₀ being the cost of the best by mean. The argmax changes only at the pairwise breakpoints
     (μᵢ − μⱼ)/(cᵢ − cⱼ), so λ is one of them. If even the cheapest spends more than that share, λ is
     set where no quality draw in [0, 1] can pay for any cost above the cheapest.
   - Pick: argmax over (model, account) of θ − λ_pool·c, the pool being the one the model bills on
     that account.
6. **Constraints.** A reviewer never shares the writer's family (the first token of the id: gpt,
   claude, grok, gemini, …). A candidate under the role's floor (a stored ratio, 0.5, of the best
   posterior mean) is never picked. A pool at its cap is out. While a pool is scarce (ρ > 1), a model
   of unknown cost is out. Each candidate's exclusion is stored with its reason.
7. **Who pays.** A run the router starts by itself (a plan, a review) is paid only by an active key of
   the app whose owner turned spend-down on and that is not used up; a key with spend-down off is never
   spent by the router. A person who names the payer for a fix (#1417) is obeyed for its plan too. The
   writer's key stays the adapter's choice (cursor-keys.ts) as before; the router prices every active
   key for it.
8. **Overrides stay, optional.** The dispatch's own model (`model_override`: the CLI's `--model`,
   spend-down) wins, then the app's per-role setting (`fix_plan_model`, `fix_write_model`,
   `fix_review_model`; null = the optimiser), then the optimiser. `cursor_default_model` keeps its
   meaning where the flag is off and is the writer's fallback when the router cannot pick (no model
   list, no evidence). Integrations still sets it; under the flag it decides nothing else.
9. **The plan step.** When a planner can be picked, fix-worker starts it (no pull request, a read-only prompt, the
   agent id seeded `<dispatch>:plan` so it never collides with the writer's) and stores it on
   `fix_attempts.fix_plan` with the writer's inputs. agent-status-poll reads it each tick; its own
   scan skips attempts still planning. When the plan ends (or fails, or runs 20 minutes) one
   conditional update claims it, the app's safety stops are asked again, and the writer starts with
   the plan, or without one and told to say so in the pull request. The writer's inputs are then
   dropped from the row.
10. **The review on Cursor credit** (ADR 0030 amendment 2026-12-15): a read-only agent on the pull
    request's head (no pull request, no push to its branch) gets the API review's own instructions
    and input and answers with the same verdict object, which goes through the same rules, comment
    and merge gate. It spans review ticks without counting a try. On a failure, an unreadable answer,
    or 30 minutes, the API review answers in the same tick; `fix_reviews.review_path` says which
    answered, and `cursor_review` records the run, why it fell back, and whether the fallback
    reviewer shared the writer's family.
11. **Every pick is stored** in `model_router_decisions`: role, model, source, account, pool, λ, ρ,
    quality mean and draw, cost and its unit, the top candidates with why each lost, and later the
    run's end, duration and measured share. Settings › Fixes shows Plan, Write and Review pickers
    ("Auto" by default) with the last pick as a mark: the model, a quality bar and a λ chip, the
    numbers in its tooltip.

## Consequences

- On 2026-12-15 every metered pool had ρ < 1, so λ = 0 and picks follow quality alone; the order is
  CursorBench's until our own outcomes move it, and a model that keeps failing here stops being picked
  within a few dozen runs.
- Each fix starts up to three Cursor agents instead of one. The plan and review are paid only from
  spend-down accounts, which on the operator's plan is credit that would otherwise expire.
- A fix takes longer: the writer waits for the plan (up to 20 minutes) and the review for its agent
  (up to 30 minutes, then the API review).
- Spend-down dispatches name their own writer model, so the optimiser does not choose the writer
  for them until the owner decides it should (an open decision). They do get a plan step and a
  Cursor review, paid from their spend-down key: up to three agent starts per fix instead of one.
- When no planner can be picked (before this migration, or with no spend-down account), the writer
  runs as before the flag, with no note about a plan.
- A person's close after a hold still counts as agreement, and people often close what the review
  held: the review's measured agreement leans towards reviewers that hold. Folds and Mushi Mushi's
  own policy closes are left out to limit this; the bias is not otherwise corrected.
- Cost stays unknown for most candidates until runs are measured; with scarce credit those models
  are not picked, which can leave a scarce pool with only priced (Claude, GPT Sol/Terra) candidates.

## Rejected

- **A fixed model per role** (Astra to plan, Grok to write, Opus to review): the owner asked not to;
  the evidence disagrees with itself (CursorBench vs our outcomes) and changes monthly.
- **Raw benchmark scores as prior means**: CursorBench solves 50–70% of its tasks; our fixes pass CI
  and review far less often, so raw scores would beat every model with our own data for dozens of
  runs. The rescale keeps the order and takes the level from us.
- **Per-run cost from Cursor**: not offered by the API (point 4).
- **A pace from the last two readings**: they are ten minutes apart and swing with one run; the
  average since the cycle began is steadier.

## Amendment (2026-12-15): a budgeted optimum, never "credit is free"

Serves promise: N4 and N6 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))

The first version set the price of credit λ to 0 whenever a pool was on pace to reach its reset
with credit left, so it picked on quality alone. It planned every fix and left spend-down on a fixed
model. The owner: "expensive doesn't mean better… expensive for a little bit of accuracy or score is
not worth it… be mathematically optimal." Unused Cursor credit rolls over to the next cycle, so a
unit of credit always buys something later. The lead paused the flag on 2026-12-15; this
amendment is what turned it back on.

**The model.** Each step (plan, write, review) is a bandit with knapsacks (Badanidiyuru, Kleinberg
and Slivkins, [arXiv:1305.2545](https://arxiv.org/abs/1305.2545)). A model m has an unknown success
rate p_m and a cost c_m per run from a finite credit budget. The near-optimal policy is Lagrangian:
pick argmax_m θ_m − λ·c_m, with θ_m a Thompson draw from the Beta posterior (§3, unchanged).

1. **λ = max(λ_opp, λ_pace) per pool, never 0.** Each pool ("Cursor models", "Other models") is
   its own budget, so each has its own multiplier, as in bandits with knapsacks.
   - **λ_opp is the opportunity cost of the pool's credit:** max over the writer candidates that
     bill that pool of p̂_m / c_m. It uses posterior means, costs in the pool's own unit (known or
     pessimistic, point 3), the writer's floor and the Pareto front. A unit of that pool's credit is
     worth what it buys at the best value for money there.
   - A pricier model m beats the most cost-effective model e only when its incremental
     cost-effectiveness (p_m − p_e)/(c_m − c_e) reaches λ: the ICER threshold rule. That is exactly
     "a little accuracy for much more credit is not worth it". For the writers who set λ, it means
     the pick at posterior means is always the best-value writer above the floor. A dearer writer
     wins only through a Thompson draw (exploration) or once our outcomes move which writer has the
     best ratio. The rule bites for plan and review, whose λ the writers set.
   - The writer's success is the value every step serves, so the pool's λ prices plan, write and
     review alike.
   - **Units.** A pool's costs are in its own percent once any routed run on it has been metered,
     else in list-price dollars. List prices convert to percent by the fitted k when k exists. Pools
     are never compared in a shared unit. Their λs are separate, and pacing tilts the choice between
     pools.
2. **λ_pace is dual (mirror) descent pacing** (Balseiro and Gur, Management Science 2019;
   [arXiv:2002.10421](https://arxiv.org/abs/2002.10421),
   [arXiv:2011.10124](https://arxiv.org/abs/2011.10124)).
   - Per account and pool, a multiplier μ is stored in `model_router_pacing`.
   - After each routed run ends: μ ← max(0, μ + (c_t/ρ − 1)/√(n+1)).
     - c_t is the run's measured share of the meter.
     - ρ is the pool's room ÷ the routed runs expected before the reset (their rate over the last
       7 days × days left, at least one).
     - n is the number of updates so far.
   - λ_pace = λ_opp·μ. Overspending raises it and cheaper models win; underspending lowers μ, but λ
     never drops below λ_opp.
3. **An unknown cost is never free.** A model with no cost in its pool's unit is priced at the
   dearest known cost on its pool. If nothing on the pool is priced, every model there costs the
   same, and quality and the pool's own λ decide. The cost is flagged `estimated` until the meter
   measures it.
   - The "Cursor models" pool has no list prices (Grok, Composer). Its models start at equal
     estimated costs, and the pool switches to its own percent once a routed run on it is metered.
4. **Measured cost.** Cursor reports no usage per run, so each pool's rise between two meter
   readings is shared among the routed runs that were *running* in that window, by the time each
   ran inside it. The first version charged only the runs that *finished* in the window, which put
   a still-running writer's burn on its planner. A run's start is stored (`run_started_at`). The
   writer's end is recorded on whichever path closes its attempt first.
5. **Pareto pruning first.** Among the models still allowed (family, floor, cap, pool hint,
   cascade), a model no better and no cheaper than another is out, with the reason stored.
6. **Weak priors.** CursorBench is worth 5 of our own outcomes and the single-run review bench 2
   (resampling moved its recall by about 20 points). Our outcomes dominate as they accrue. Each pick
   stores p̂ and its 90% posterior interval.
7. **The write cascade** (FrugalGPT, [arXiv:2305.05176](https://arxiv.org/abs/2305.05176);
   RouteLLM, [arXiv:2406.18665](https://arxiv.org/abs/2406.18665)).
   - The first write is the best by θ − λ·c, which favours value for money.
   - After a write on the same report failed (the run failed, opened no PR, CI went red, or the
     review said hold or fix first), only models with a higher posterior mean than every model that
     failed it are tried.
   - The ladder is learned through the posteriors. With nothing stronger left, the normal pick
     stands.
8. **The plan step is its own bandit per kind of report** (ADR 0134's kinds: how it was diagnosed ×
   where it came from).
   - It has two arms, with a plan and without one, each Beta(1,1) plus that kind's fixes over 60
     days (`model_router_plan_arms`). A plan that failed or timed out counts as without.
   - The step runs iff the sampled uplift θ_with − θ_without > λ·c_plan, where c_plan is the chosen
     planner's cost.
   - A skipped step is stored, with its uplift and threshold, and is not a plan model's outcome.
   - `project_settings.fix_plan_mode` forces it on or off; null leaves it to the optimiser. In the
     console these are "Always", "Never" and "When it pays".
9. **Review by risk tier.**
   - The tier is the change's quality-gate tier (sign-in, payments, data and server = 1; deps, CI and
     deploy = 2; the rest = 3; an unread file list = 1).
   - The reviewer's skill is F-beta of recall and precision, with β stored per tier as role-wide
     rows: 2, 1 and 0.5. β is how many times recall counts over precision (the F-measure, van
     Rijsbergen 1979).
   - The pick is θ − λ·c, so a dear high-recall reviewer wins only when its gain beats its cost at λ.
   - Cursor credit is already paid and the API review is new money, so the API review answers only
     when no Cursor reviewer can be picked or the Cursor run fails. The family rule stays.
10. **Spend-down runs through the optimiser** where the flag is on.
    - Spend-down still names the payer key, and it passes the pool `spendDownPlan` chose
      (`dispatch_metadata.spend_down_pool`) instead of a model.
    - The optimiser picks the writer and planner within that pool.
    - A person's own `model_override` still wins. With the flag off, `SPEND_DOWN_POOL_MODEL` stays.

**Consequences.**
- At posterior means the writer is the best quality-per-credit model above the floor, not the
  strongest. A dearer writer gets tried through Thompson draws, and takes over once our outcomes
  show it is the better value.
- A pricier model has to earn its place through our own outcomes.
- Plans run only on kinds of report where they measurably lift the ship rate, plus the
  exploration Thompson sampling gives an untried arm.
- Grok and Composer start at equal estimated costs on their own pool until their meter shares are
  measured.

**Rejected:** λ = 0 when credit would expire (credit rolls over); a fixed dollar budget per fix
typed by the owner (λ_opp and pacing derive it from data); one shared dollar unit for both pools
(the "Cursor models" pool has no list prices, so its models could never be measured into it).

**Decided 2026-12-16 (was open): a review's worth per risk tier comes from evidence.**
- V_tier = 1 + (harm_tier − harm_all) / harm_all. Harm is the rate at which merged AI fixes of
  that tier regressed, were reverted or reopened within 30 days (`fix_regressions`, or the report's
  `reopened_at`). The tier comes from the fix's stored file list, by the review's own path rules
  (review r4 P1-5).
- harm_tier is shrunk toward harm_all with a Beta-style pseudo-count of 20. V is floored at 1, so a
  review is never worth less than plain quality. Under 30 outcomes in a tier, V = 1.
- The review score is V_tier·θ − λ·c. Each pick stores V_tier with its n and source in its `why`.
- So a tier whose fixes really come back more often buys recall from the evidence, not from a
  number anyone typed.
- On 2026-12-16, over merged fixes 30 to 90 days old: tier 1 had 41 (11 came back, V = 1, below
  the overall rate), tier 2 had 13 (too few, V = 1), tier 3 had 295 (117 came back, V = 1.05).

**Amendment (2026-12-16): two paths the router left out.**
- An app with Cursor credit but no AI key still gets the Cursor review. The review is skipped as "no
  reviewer available" only when neither the Cursor path nor an API key can answer.
- A review follow-up (findings round or CI repair) is a `write` pick through the optimiser, paid by
  the follow-up's own key and limited to the pool the fix's dispatch was sent to spend. A model a
  person set for follow-ups, or for the escalation round, still wins.

**Known limits (accepted, 2026-12-16).**
- At posterior means the writer is always the best-value model above the floor. This is the
  intended behaviour: a dearer writer is tried through Thompson draws and takes over only when our
  outcomes show it is the better value.
- The "Cursor models" pool starts with equal estimated costs until its runs are metered.
- A follow-up's run was not metered on its own until 2026-12-17 (below).

**Amendment (2026-12-17): a run is charged only while it runs.**
- Four runs whose end nobody stored (two skipped reviews, two writers) took 79 points of two
  accounts' meters between them: each kept a share of every rise for two days. Runs beside them
  were charged too little.
- A run with no stored end now counts for two hours at most (the longest real one took 50 minutes).
  It is then closed with `measure_note` `end_unknown`. A noted share is not a price, so costs and
  pacing leave it out. A skipped review stops its Cursor run and closes its decision at once.
- Changes a person asked for and review changes take their own share, in
  `fix_change_requests.measured_pct` and `fix_review_followups.measured_pct`. Their cost no longer
  lands on whatever review ran beside them.
- The cap saved for a key holds for a key chosen by name too (review changes, conflict agents).
