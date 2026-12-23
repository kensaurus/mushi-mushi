# 0039. Better models make Mushi better: the yardstick for every feature

Status: Accepted Date: 2026-10-22

Related: ADR [0030](0030-agent-pr-review-gate.md) (Opus review gate), ADR
[0035](0035-verified-fixes-merge-on-proof-not-on-a-verdict.md) (verified
fixes), `_shared/models.ts`, `_shared/claude-request.ts`
(`resolveClaudeModel`), `_shared/project-models.ts`.

## Context

The owner set this test on 2026-10-22: "if the LLM models keep getting
better, will our system do better? It should always be this yardstick when
implementing new features and enhancing."

Most of Mushi already passes. Diagnosis (`stage2_model`), the quick check,
the judge and the built-in fix agent read their model from
`project_settings`. Cursor follow-ups and spend-down read theirs from
organization settings. One stage did not: the agent PR review called the
`AGENT_PR_REVIEW_MODEL` constant, so a better reviewer needed a code change
and a deploy.

## Decision

Every feature is judged by one question: **when the models get better, does
this get better on its own?**

1. **The model is a setting, never a constant.** Each LLM stage reads its
   model from project or organization settings, then an edge secret, then
   the code default. Upgrading must need no code change. Retired ids map
   back to the default (`resolveClaudeModel`).
2. **Code for facts and safety, models for judgement.** Matching an
   advisory to a version, merge gates, test proof, budgets and permissions
   are deterministic code: a better model must not be able to talk its way
   past them. Diagnosis, fix plans and reviews go to the model, so they
   improve as it does.
3. **Give the model evidence, not workarounds.** Prefer more context (the
   diff, the logs, the report, the codebase graph) to prompt tricks that
   patch one model's weakness. Remove a workaround when a newer model no
   longer needs it.
4. **Measure outcomes per model.** Verdict rates, merged-and-stayed-fixed,
   regressions and cost per merged fix are stored with the model that
   produced them (`llm_invocations`, `fix_reviews.model`), so "better" is visible
   and comparable.
5. **Say it in the plan.** A plan or PR that adds an LLM stage states how
   that stage behaves when the model improves.

First application, in the same PR as this ADR:
- `project_settings.agent_pr_review_model` (migration `20261022021555`);
- the `AGENT_PR_REVIEW_MODEL` edge secret;
- the settings API field (project admins only, Claude ids only, null resets).

## Rejected

- **Pinning the best current model in code and bumping it per release.**
  That ties every model upgrade to a deploy, and a self-hoster to our
  release cadence.
- **Letting the model decide merges or safety checks on its own.** A better
  model is still not proof. ADR 0035 keeps merges on evidence.

## Consequences

- New LLM stages ship with a settings column or an organization setting
  plus a default, not a bare constant.
- Code review checks for a hard-coded model id outside `_shared/models.ts`
  defaults.

## Amendment 2026-10-31: the organization chooses Claude or OpenAI

The owner, 2026-10-31: "my Claude credits are running low on Claude api. try
… switching to openai api key for now that is already stored on the
settings. use latest model with similar model and pricing like opus 5.5."

- `organizations.ai_provider` (`anthropic` default, or `openai`; migration
  `20261030235848_org_ai_provider.sql`) is set in the console at Settings →
  AI keys → **Run AI on**, by an organization owner or admin
  (`PATCH /v1/admin/byok/ai-provider`). Choosing OpenAI with no OpenAI key
  opens the add-key form instead of refusing.
- On `openai`, no Claude key reaches any caller. `resolveLlmKeys` returns no
  Claude keys, and `platformAnthropicKey` replaces every direct read of
  `ANTHROPIC_API_KEY`. Only pausing the Claude key was not enough: the
  resolver then fell to the legacy field and the platform key.
- The pull request review (ADR 0030) runs on the app's OpenAI key when it has
  no Claude key, never on a platform key. The model is the project's
  `agent_pr_review_model` when it is a `gpt-…` id, else `OPENAI_PRIMARY`.
  Verdicts name the reviewer that actually ran ("GPT review: merge").
- `OPENAI_PRIMARY` is `gpt-6.1-sol` ($2 / $10 per 1M tokens) and `OPENAI_MINI`
  is `gpt-6-luna` ($0.10 / $0.50), per OpenAI's pricing page as read on
  2026-10-31. Opus 5.5 is $4 / $20.
- ADR 0035's second judge is meant to come from a different model family.
  While an organization runs on OpenAI, both the review and the second judge
  are OpenAI models. This is accepted for the duration; switching back to
  Claude restores the two families.
- Screenshot vision runs on Claude only, and is skipped while on OpenAI.

## Amendment 2026-11-21: platform AI follows the KENSAURUS AI routes

The owner, 2026-11-21: "move all services using CLAUDE API to openAI API
(cheaper and latest model) … easy to switch, monitor, auto-switch and notify …
not hard coding" (Claude credit at $1.30, OpenAI at $221).

- Which provider and model a platform-key call uses (Mushi-hosted AI, billed
  to the KENSAURUS wallet) comes from kenji `kensaurus_ai_routes`, per
  (app `mushi-mushi`, feature), through the vendored
  `_shared/kensaurus-ai-routes-client.ts` (CONTRACT 2026-11-21). mushi keeps no
  provider order of its own. A switch, a new model or a kill switch is one row
  on kenji, edited on the console's Providers & AI routes page.
- `withAnthropicOrOpenAi(db, project, claudeFn, openAiFn, { feature, tier })`
  is the one choke point. It runs the app's own Claude keys, then its own
  OpenAI keys (BYOK unchanged, with the caller's model), then the platform
  keys through `withPlatformRoute`. That walks the route's candidates in
  order, with down and recently failing providers last, and puts the route's
  model in `key.model`. Every chat feature calls it, the former self-resolving
  jobs included.
- The resolver no longer hands out the platform Claude key. `platformAnthropicKey`
  and `_shared/project-llm-key.ts` are gone. Embeddings and speech-to-text
  stay outside the routes.
- Without a kenji token (a self-host) nothing calls kenji. The built-in
  OpenAI-first list runs (OpenAI, OpenRouter, then Claude), and so does a cold
  instance when kenji is slow (800 ms).
- A spent account is its own failure class, `payment` (Anthropic's 400 "Your
  credit balance is too low", 402, OpenAI `insufficient_quota`). It is reported
  to kenji's provider ingest, which opens an incident, posts to Slack and adds
  an ops event, and the next candidate runs. `fallback_used` means only that
  the route's priority 1 did not answer.
- The drill is the kill switch on kenji. `KENSAURUS_LLM_DRILL=<provider>:payment`
  works only on calls marked `drill: true` (tests).
- The code tier moves to `gpt-6.2-sol` (`OPENAI_PRIMARY`; same $2 / $10 as
  6.1 Sol). Calls stay on the AI SDK's chat-completions path, which has run
  every OpenAI-organization call since 2026-10-31.
- Rejected: a mushi-local `MUSHI_HOSTED_LLM_ORDER` (the owner wants one control
  plane), and flipping `ai_provider`'s default, which would also take away
  customers' own Claude keys.

## Amendment 2026-12-23: a new release needs no code change

The rule above says every feature improves when models improve. In practice a
release waited for people: an id had to be added to a list, a price to a page,
an evidence row to the router, and a request shape to the client. Two Claude
releases on one day showed the cost. From now on:

- **A successor is recognised by its shape** (`_shared/model-line.ts`). An id
  is split into its words (the line) and its numbers (the version). A model
  follows another when the line is the same, the version is higher, no
  published price is higher and the context is no smaller. Snapshots,
  previews and fast variants follow nothing, and an unknown price is never
  "no dearer". The repository that keeps the shared AI routes has its own copy
  of the rule and its own tests. It is stricter in one place: it moves a live
  route only when both context sizes are known.
- **Stored model ids stay concrete.** There is no "latest" alias in a route, a
  setting or a cost row, so what ran can always be named. A model a person
  saved is never changed.
- **Requests** (`claude-request.ts`): a Claude release this code does not know
  gets the strictest current rules (no sampling settings, no forced tool, no
  way to turn thinking off). `schema_enforcement_failed`
  is resent once, in the time the call has left; both calls are counted.
- **Known models** (`known-models.ts`) are the daily model registry plus the
  list in `llm-cost.ts`, which is what is left when the registry cannot be
  read. The aliases a self-hosted server writes, and the budget's estimate for
  an unpriced call, still use the list: both need a small, fixed set.
- **The router** (ADR 0140): a listed model with no evidence for a role takes a
  copy of its predecessor's at the lowest weight, marked `inherited_from` in the
  candidates and named in `why`; a cost per run copied with it is marked too. It
  runs its own default variant. Until it has five outcomes of its own in the
  role (`INHERITED_TRIAL_OUTCOMES`), the comparison on price and quality neither drops it
  because of its predecessor nor drops the predecessor because of it, and the
  quality floor does not apply to it: at the lowest weight one lost run would
  put it under the floor for good. The price of credit, the caps and the
  reviewer's family rule hold as before.
- **Costs in Langfuse** come from the same price lookup as the
  `llm_invocations` row, for every call the row is written for, except
  embeddings: Langfuse bills by the item, and they are most of the calls at
  almost no cost (`LANGFUSE_TRACE_EMBEDDINGS=on` sends them). A call with no
  price is sent with no cost and the reason, never 0. A row priced later, after
  the price list was unreachable, keeps the older trace as it was sent.
- **The console** keeps words, not lists: pickers, names and prices come from
  `GET /v1/admin/byok/anthropic/models` (`claude-catalog.ts`). A
  recommendation moves to the newest release that stands in for it.
- **The ratchet**: `pnpm check:residue` counts model ids written in the source
  and refuses a higher count. The cost importer's dated price table
  (`scripts/lib/model-prices.mjs`, ADR 0098) is a script run by hand and is not
  counted.

- **A route's first model** (kept in the shared route table) moves by itself only
  after both models were scored on the same golden cases and the newer one is no
  worse. Mushi Mushi posts no such scores yet, so a person switches it with one
  press on the Routes tab.
- **Known limit:** a model can need data retention that the platform key's
  account does not have. Nothing here checks that beforehand. The vendor's 400
  is reported as `config`, the next step of the route answers, and a model that
  was switched in is put back.

What does not move by itself: the stage defaults in `models.ts`. They are tied
to the prompt eval record (ADR 0089), so a new default needs a new eval run.

Rejected: an alias such as `claude-opus-latest` (the vendor decides the day
behaviour changes, and the cost row no longer says what ran), and copying a
predecessor's price (a price is read, never guessed).
