# 0088. Every merge path runs the same gates, and a person approves what an agent asks to merge or start

Status: Accepted 2026-12-02 by team-lead (Claude) under the owner's approval of
the security release ("please proceed ... complete everything thoroughly").
Date: 2026-12-02
Amended by: ADR [0170](0170-one-prompt-setup.md) (a third kind of request: settings an agent proposes)

Related: ADR [0030](0030-agent-pr-review-gate.md) (the AI review gate and
the console override), ADR [0035](0035-verified-fixes-merge-on-proof-not-on-a-verdict.md) (the
fix-verifier's service merge), ADR [0083](0083-proof-for-every-agent-kind.md) ("Merge
without CI" and weakened tests), ADR 0090 (append-only audit log; the merge
routes write their audit row first). Code: `_shared/gated-merge.ts`,
`_shared/fix-review.ts` (`overrideRefusal`), `_shared/approvals.ts`,
`_shared/person-confirmation.ts`, `_shared/key-action-scopes.ts`,
`_shared/github-job-scope.ts`, `_shared/auth.ts` (scopes, fresh key rows),
`api/routes/fix-merge-run.ts`, `api/routes/fix-dispatch.ts`,
`api/routes/approvals.ts`, `api/routes/project-keys.ts`, `mcp/person-gate.ts`,
console `ApprovalsPage.tsx`, `KeyActionScopes.tsx`, `MergeGateRefusal.tsx`.
Migration `20261202200000_merge_scopes_and_approvals.sql`.

## Context

Mushi can merge a fix's pull request and start fix agents for a project. Before
this ADR:

- the stricter merge checks (CI ran on the head, no weakened tests) applied only
  to Mushi's own service merge; a console or API-key merge skipped them, and a
  PR with no review row merged as "not reviewed";
- an API key with `mcp:write` could merge (`merge_fix`, `mushi fixes merge`,
  the SDK upgrade merge) and start fix agents with no person involved; MCP's
  "confirm with the user" was text in the tool description only;
- every GitHub App installation token could reach every repo of the
  installation with every permission the App holds;
- a revoked key kept working for up to 30 seconds on a warm worker.

## Decision

1. **One set of gates for every merge.** `gatedMergePullRequest` is the only
   merge (a test scans for other callers). Every caller (console session, API
   key, MCP, service) is held to the same checks on the exact head it merges:
   - for a fix PR (code Mushi's agents wrote), an AI review verdict that
     finished on this head, and no hold on any review. A person's own PR
     merged from the Pull requests page, or an SDK upgrade, has no AI review
     to wait for: the person who clicks merge is its reviewer. An API key can
     merge only fixes, so a key always gets the review gate;
   - CI ran on this head and passed (the base branch's required checks when it
     names them; "Merge without CI" lets an untested head through, never a
     failing or running one);
   - the diff weakens no test and touches no protected path.

   GitHub's merge is pinned to the head the gates saw, so a push after the
   check makes GitHub refuse. Every merge is audited with that head and how it
   passed. The refusal lists every gate that failed (`gates[]`).
2. **Overrides are a person's, with a reason.** Only a project owner or admin
   in a console session can merge past a failed gate (`override` +
   `overrideReason`, audited as `gate_overrides`). An API key, MCP and the
   service never can. Members can merge a PR that passes every gate; viewers
   cannot merge. A GitHub read failure is never overridable.
3. **Two new key scopes, implied by nothing.** `fixes:merge` (ask to merge a
   fix's PR) and `fixes:dispatch` (ask to start a fix agent). `mcp:write` no
   longer merges or dispatches. Existing active `mcp:write` keys get
   `fixes:dispatch` written onto the key by the migration, and newly minted
   `mcp:write` keys (CLI login, console, OAuth, account keys) get it too,
   because every dispatch a key makes waits for a person anyway. No key gets
   `fixes:merge` by default: an owner or admin switches it on per key in the
   console ("Can ask to merge"), audited. A key without the scope gets 403
   `INSUFFICIENT_SCOPE` naming the switch.
4. **A key only asks; a person approves.** A merge or dispatch from an API key
   stores a row in `approvals` (kind, target, project, the key that asked,
   status, approver, reason, expiry 24 h) and answers 409 `APPROVAL_REQUIRED`
   with a console link. A project member (not a viewer) approves or declines
   under "Waiting for your OK"; approving runs the action as that person
   through the same code, so every gate runs again, and a merge is pinned to
   the head the key saw. One pending row per action; approve is a
   compare-and-swap, so two clicks run it once. `_shared/approvals.ts` is the
   module other surfaces (Slack, ADR 0093) build on: `claimApproval` with
   `decidedVia: 'slack'` and the mapped Mushi member, then the same executor.
5. **MCP elicitation.** The hosted MCP server asks the person in the client
   when the client declares the `elicitation` capability (2026-07-28 MRTR). On
   `accept`, it signs a two-minute, single-action confirmation (HMAC with the
   edge functions' internal secret, bound to the action, target and key) and
   the api runs the action without a console approval. Clients without
   elicitation, the stdio server and the CLI get `approval_required`; the
   agent checks it with `get_approval`, the CLI exits 4 ("waiting, nothing
   ran") or waits with `--wait`.
6. **Per-job GitHub tokens.** Every installation token is minted for one
   repository with only the permissions that job needs:

   | Job | Required | Optional (dropped if the App lacks it) |
   | --- | --- | --- |
   | read | contents:read, pull_requests:read | |
   | merge (console merges) | contents:write, pull_requests:write, checks:read | statuses:read, workflows:write |
   | merge_queue | contents:write, pull_requests:write, checks:read | statuses:read, workflows:write, actions:write, administration:read |
   | fix_worker | contents:write, pull_requests:write | |
   | pr_review | pull_requests:write | |
   | fix_verifier | contents:write, pull_requests:write, checks:read | statuses:read, workflows:write |
   | revert_pr | pull_requests:write | |
   | pr_check (ADR 0116, amended 2026-12-05) | contents:read, pull_requests:read | checks:write (posts "Mushi check"; without it the console says so) |
   | ci_cost_fix | contents:write, pull_requests:write, workflows:write | |
   | sdk_upgrade | contents:write, pull_requests:write | |

   A required permission the App does not hold is a clear 409 naming it.
7. **Revocation is fresh for writes.** A route that needs a write scope reads
   the key row at most 2 seconds old; a revoked key is also dropped from the
   read cache when seen.

## Consequences

- Scripts and agents that merged with an `mcp:write` key now get 403 (no
  `fixes:merge`) or 409 `APPROVAL_REQUIRED`. The error says what to do. The
  docs (MCP, CLI, "Approvals") explain it.
- A PR that never got an AI review no longer merges silently; the console
  shows "Merge anyway" with a reason to owners and admins.
- The migration must be applied before api and mcp deploy; until then a key's
  merge or dispatch answers 503 `APPROVALS_UNAVAILABLE` (nothing runs).
- What elicitation does not prove: that the client showed the question to a
  person. A conforming client does, and does not let the model answer it; a
  key holder who writes their own MCP client can answer it themselves. A
  project that needs a console approval for every agent action should not hand
  out keys to custom clients; a per-project switch that turns the elicitation
  path off is a possible follow-up.
- The SDK upgrade merge is a console click only; the start of an SDK upgrade
  job is unchanged.

## Amended 2026-12-17: an AI agent's own account is never the person

Recorded by the lead; not yet confirmed by the owner in the console.

An AI agent signs in to the console with its own account (`MUSHI_AGENT_USER_IDS`,
ADR 0124). Its session looks like a person's, so the merge gate treated it as
the "you" a *needs you* waits for and let it merge without a verdict. Now:

- **It merges only an AI fix the quality gate says to ship, on the exact head
  being merged**, whatever the app's gate mode. Needs you, hold, no verdict, a
  verdict on an older commit and a pull request that is no AI fix all refuse
  (`AGENT_NEEDS_SHIP`), and no role or reason overrides it.
- **What it queues is held to the same**, alone and in a train. A person who
  approved that head decided it, so the queue may merge it then.
- **It approves nothing a person is asked to approve**: not a fix the quality
  gate stopped, and not a key's merge request, whatever the risk. An approval it
  left before this change does not count.
- A draft it queued waits for a person to mark it ready. Open safety stops hold
  its merges as they hold Mushi's own.

`gatedMergePullRequest` requires `userId`, so a new merge route cannot leave out
whose merge it is. Nothing in the console loosens this rule. A person's merges
are unchanged.

## Amended 2026-12-17: an app where only the owner merges

Recorded by the lead; not yet confirmed by the owner in the console.

`project_settings.owner_merges_only`, per app, off by default. Where it is on,
it wins over everything else: the queue, trains, Decide for me, the verified
merge, an admin, an API key and an AI agent's account are all refused
(`OWNER_MERGES`), whatever the verdict. An owner merges from the console with a
fresh passkey or authenticator proof. A setting that cannot be read refuses.

- Turning it on only tightens, so an owner or admin may, an agent's account
  included. Turning it off is an owner's, never an agent account's
  (`_shared/loosen-rule.ts`, where the check that it is really the owner belongs).
- A key's merge request still reaches the owner: it merges nothing by itself.
- It cannot stop a merge made on GitHub. That needs a branch protection rule.
