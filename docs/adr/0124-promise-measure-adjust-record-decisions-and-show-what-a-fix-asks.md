# 0124. Promise, measure, adjust: record who decided each fix, and show what each fix asks

Status: Accepted (2026-12-05). The owner asked to rethink a console that "doesn't adapt to the
user's needs"; the lead approved the research's "Promise, measure, adjust" plan as release 7 under
the owner's delegation. Phases 0 and 1 are built here. Phases 2–5 wait for at least two weeks of
the baseline this ADR starts recording.
Date: 2026-12-05

Amends, **only when the ledger and budget phases ship** (until then every rule below holds
unchanged): ADR [0035](0035-verified-fixes-merge-on-proof-not-on-a-verdict.md) §6 (the diff
budget), [0055](0055-decide-for-me.md) (grace times and the redo rule),
[0069](0069-builder-console-is-the-fix-loop.md) (Home's "Needs you"),
[0075](0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md) §6 (the brakes) and
[0102](0102-quality-gate-and-rollback-for-ai-made-fixes.md) §2 (the model record). It does not
amend [0092](0092-automatic-safety-stops.md): safety stops stay fixed. It extends
[0089](0089-prompt-changes-need-an-approver-and-a-golden-set.md) without changing it.

## Context

In the 30 days to 2026-12-05 Mushi opened 1,070 fix PRs across 8 apps. 54 merged on their own;
287 shipped folded into batch PRs; 658 closed unshipped. Mushi could not say who closed 161 of
those, 90% of shipped fixes were decided by fold agents, and nothing recorded whether a person
read a fix PR at all. Every rule that shapes what Mushi asks of people is a constant: 5 open PRs,
100 dispatches a day, 3 attempts per report, 6 h and 48 h graces, a 3-file/150-line budget. None
of them reads how this repo's people actually answered Mushi's PRs.

The research (`status/pipeline-rethink.md`, team notes, 2026-12-05) found:
- trust has to be calibrated per function (Lee & See 2004);
- a "~2 minutes" label is itself a decision aid that invites rubber-stamping, unless what was
  not checked sits beside it and high-risk changes never get it (Parasuraman & Manzey 2010);
- fewer, right suggestions protect trust (Google, ML code-review edits, 2023);
- predicted review effort plus the right actor shortens PR life (Microsoft Nudge, 2023);
- learned memory can degrade safety abruptly, so learned state needs provenance, approval and
  expiry (Misevolution, ICLR 2026).

A policy that learns from today's data would learn the fold agents' taste as "the user's trust".
So the first step only records, and the second only shows.

## Decision

### Phase 0: outcome truth (records only)

1. **One decision per fix attempt** in `fix_decisions` (migration 20261207100000), written
   through `record_fix_decision` by every path that sees a fix PR merge, fold or close:
   - the GitHub webhook (`merged_by`, `sender`);
   - the console merge and bulk close;
   - Decide for me;
   - a newer fix superseding an older one;
   - the repo clean-up;
   - ci-sync and the release scan.

   `decision` is merged, folded, rejected, superseded or closed_by_policy. `decided_by_kind` is
   the lead's four kinds:

   | Kind | Who |
   |---|---|
   | person | a human account |
   | fold_agent | closed into, or shipped in, a batch PR |
   | mushi_policy | Mushi's App, the queue on its own, Decide for me, supersede, clean-up |
   | external | another bot, an automated client, or a sweep that could not tell |

2. **How the kind was known** (`actor_evidence`):
   - `console_session`;
   - `console_automation`: a console under a driven browser (`navigator.webdriver`) or an API
     key;
   - `github_login`, `github_bot`, `mushi_app`, `fold_listing`;
   - `none`.

   A sweep that could not tell writes `external` with `none`. This is not a fifth kind: the lead
   fixed four. A later writer that knows the actor replaces it. Merged or folded always replaces
   a close, because the fix shipped after all. Otherwise the first attributed row stays. A path
   that did not see the decision happen (the row was already merged or closed) may only improve
   a row and never adds one, so nothing from before deploy is backfilled.
3. **A GitHub login is weak evidence of a person.** Agents on the owner's machine act with the
   owner's own token, so a merge by a human account may be an agent. The baseline
   (`fix_outcome_baseline`) counts a person's decision as a person's only with:
   - a non-automated console session; or
   - a human GitHub review on that PR before the decision.

   Folds never count as a person's decision, whoever merged the batch. The lead's decision:
   **no delegate reviewers**. Only the owner, as a person, counts; fold agents never do.
4. **Review attention** in `fix_attention_events`. Each row stores the actor KIND only (person,
   bot, automation), never a login and never a raw time. The sources:
   - GitHub reviews and review comments: the `pull_request_review` and
     `pull_request_review_comment` webhooks, once the App subscribes to them. Until then the
     same rows come from `GET /pulls/{n}/reviews` when a fix PR is decided.
   - Console views of a fix, with a dwell bucket (under 10 s, 1 min, 5 min, 15 min, longer).
     The console sends one request when the view ends, never on a timer.

   Bots, Mushi's own AI review included, are never a person's attention.
5. **Privacy.** Raw attention rows become daily counts (`fix_attention_daily`) after 90 days,
   and GitHub logins on decisions are cleared after 90 days. `retention-sweep` runs this nightly
   through `fix_attention_rollup` and skips projects on legal hold. Every table is service-role
   only, with no client grants.

### Phase 1: the expectation contract (show only)

6. **Code computes it, never a model** (`_shared/expectation-contract.ts`), from the diff and
   Mushi check's items:
   - the change type, files and changed lines;
   - the risk tier and areas (`changeRisk`, ADR 0102);
   - what Mushi checked, held and did **not** check;
   - a review-time bucket: about 2, 10 or 30 minutes, or more than 30.
7. **The bucket is a fixed lookup** on size and risk. It never uses this repo's history; that
   is the ledger phase.
   - A high-risk change never gets about 2 minutes.
   - A migration, or a change touching permissions, payments, sign-in or secrets, is more than
     30.
   - Anything not checked lifts it to at least 10.
   - A hold lifts it to at least 30.
   - "Not checked" is never empty: no Mushi check reads the logic of a change. It always sits
     beside the time.
8. **Where it shows.** Only on PRs a Mushi fix attempt owns:
   - stored on `pr_checks.expectation` and `fix_attempts.expectation`, for every app;
   - in the fix's detail in the console, for every app (show only, inside Mushi);
   - on GitHub, behind release flag `fix_pr_expectation_contract` (ADR
     [0122](0122-hosted-changes-ship-in-rings-with-a-widget-switch-and-one-step-rollback.md),
     ring 0 first, removed by 2027-01-05): first in the Mushi check summary (its conclusion is
     unchanged), and appended to the PR body between `<!-- mushi:expectation -->` markers.
     That text lands in public users' repos, so they get it only after the ring-0 soak.

   The body writer is single and idempotent. It uses its own token scope (`fix_pr_body`:
   pull_requests write). It never touches a person's PR or a closed PR, keeps the
   `Mushi report:` lines first, and its text can never read as a report, fold or "Resolved"
   line. The CLI's own PR body (MIT, published) is unchanged.
9. **Show only.** Nothing reads the contract, the decisions or the attention to merge, hold,
   close, dispatch or retry.

### Later phases (not built; wait for ≥ 2 weeks of baseline)

10. **The outcome ledger**, per (repo × change type × risk class) and counted apart by decider
    kind:
    - it may tighten on its own;
    - loosening is only a proposal a person accepts, with a reason, an audit and a 90-day
      expiry;
    - gates, safety stops, permissions and protected paths never adapt.
11. **The attention budget and Today's review queue** limit the asks that reach a person, never
    the drafts.
12. **Stops per repo.** The lead's decision: a change-failure-rate stop per repo, on 0092's
    regression stop.
13. **The fix-stage golden set** is built from synthetic rewrites only. The lead's decision:
    never fixtures from private repos in this public repo.

## Consequences

- From deploy on, every fix PR's final decision has a kind and its evidence. The baseline view
  gives the before-numbers for the later phases. Older decisions stay unknown.
- Mushi fix PRs of ring-0 apps gain one section in the Mushi check and one block at the end of
  their body; every other app gets them when the flag moves to everyone after the soak. Upgrade
  note: What's new, 2026-12-07 entry. A person's PR is never changed.
- The GitHub App needs two more webhook events (`pull_request_review`,
  `pull_request_review_comment`; no new permission). Until they are added, attention comes from
  the decision-time read. Release 7 operator step: after the merge, an agent subscribes the App
  to both events in the owner's signed-in stored browser profile (GitHub → Settings → Developer
  settings → GitHub Apps → Mushi → Permissions & events), then confirms a review delivery in
  the App's Advanced → Recent deliveries.
- Known gaps, stated rather than hidden:
  - An agent driving the owner's own Chrome (not a WebDriver browser) is not detected as
    automation.
  - A merge through `/projects/:id/pull-requests/.../merge` is seen only by the webhook, as
    Mushi's App.
  - A one-file docs change with nothing else unchecked can read "about 2 minutes".
- Rollback: drop the objects listed in the migration header. The code treats a missing table,
  column or function as "not recorded" and never fails a merge, a close or a check because of
  it.

**Amendment 2026-12-09 (review r2 P1-D).** A batch's members include held Mushi Mushi fix PRs whose
every file it changes, listed or not (`_shared/fold-holds.ts`); the Mushi check fails its Folded
fixes item until each is listed or set aside with "Not in this batch: #N". A batch that ships past a
hold with no person decision says so on the fix's timeline ("past the AI review's hold: no person
decided"). Found on #1418, which shipped #1414 past its hold with no decision; 201 held fixes shipped
in batches over 30 days, none with a person decision.

## Amendment 2026-12-10: a console session is not evidence of a person (review r4 R4-2)

Decided by the lead (Claude) on the owner's delegation; the owner chose the sign-in step and the
agent account (2026-12-10). D29 in `docs/experience/delegated-decisions.md`.

On 2026-12-09 four "Person" rejections on mushi-mushi (#1417, #1444, #1445, #1447) were the lead, an
AI agent, driving the owner's stored console profile; `navigator.webdriver` did not catch it.

- A console decision counts as a person's only with a fresh Supabase Auth MFA check in the same
  browser: the access token's `amr` carries `totp` (or `mfa/webauthn` where the auth server allows
  it) at most 120 s old, used once (`person_proofs`). It is recorded as `person_verified` with the
  proof id. A passkey proof also needs its stored user-verification flag set; unreadable counts as
  not verified. One check covers one decision, or one batch the person saw listed (a bulk action
  spends it once per listed item within 10 minutes, `person_proof_uses`).
- Without a check the decision is recorded as `console_unverified` and never counts as a person:
  not in `fix_outcome_baseline`, N6, `high_risk_unread`, hold clears, Judge "reviewed" or blind
  labels. `console_session` rows written before migration 20261216180000 read as unverified; none
  are rewritten.
- Three actions refuse without a check: a hold's "fine", Merge anyway, and a console merge or
  approval that ADR 0132 asks a read for. Mushi Mushi merging on its own (merge queue, release
  trains, the verified merge) takes only a person's verified decision on that head as the read
  (`fix_verified_reads`); console views and GitHub reviews stay attention signals.
- An AI agent works through its own account, listed in the edge secret `MUSHI_AGENT_USER_IDS`.
  Every decision it writes is `decided_by_kind` 'agent' with `actor_evidence` 'agent_account', even
  with a proof (it can compute codes for an authenticator it enrolled), and it is refused the
  person gates.
- Once a user has a verified factor, the console asks for it right after sign-in, so every session
  is two-step and a check never signs out the person's other sessions (Supabase deletes a user's
  sessions below AAL2 on each MFA verification).
- A new authenticator counts only once confirmed from the emailed link, or 24 h after the alert
  email went out; Supabase's own "new factor" email is on too. A test
  (`person-decision-writers.test.ts`) lists every path that writes a decision.
- Hosted Supabase refused WebAuthn MFA ("Enabling of MFA with WebAuthn not currently supported",
  2026-12-10), so the hosted console uses an authenticator app; `MUSHI_PASSKEY_MFA=1` offers
  passkeys where the auth server allows them.

Known gaps, stated rather than hidden: an agent in full control of the page could swap what is sent
while the person answers the check; the authenticator's QR code is on screen once while it is added,
so an agent watching then could copy it (the alert emails and the 24-hour wait are the guard; add it
while no agent drives the browser); the confirm link is only as strong as the mailbox; agent
accounts are only as complete as the `MUSHI_AGENT_USER_IDS` list; the sign-in step is the console's,
not enforced by the API (a client that skips it still cannot prove a person); a GitHub login is
still weak evidence.

**Amendment 2026-12-17 (the owner chose the option "Back to the agent"; D31 in `docs/experience/delegated-decisions.md`).** The
attention budget judges a fix by its risk, not by its app's whole record. High and unknown risk
always count as needing a person. A low-risk fix the AI review holds goes back to the agent, so it
counts neither as needing a person nor as supervision debt.
