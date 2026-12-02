# 0082. "Already fixed" needs proof before it closes anything

Status: Accepted (2026-12-02). The owner approved the pipeline-safety plan on 2026-12-02 ("All of it, safety first"), including superseding Accepted ADRs where the plan needs it. It supersedes the `already_fixed` row of [0076](0076-sentry-intake-tenant-guard-verdicts-and-noise.md) §2 and the commit case of the local `gone` close (ADR [0048](0048-local-workers.md) amendments, `mushi work`). 0076 carries a note.
Date: 2026-12-02

## Context

A fix agent that opens no pull request can say the bug is `already_fixed`. Under 0076 that answer, on its own, did this:

- the report moved to `resolved`, and every linked Sentry issue was resolved;
- from a cloud agent, `mushi work` or MCP alike;
- locally, `mushi work` closed the report as `fixed` whenever the agent named any commit that was on the base branch, however old and whatever it changed.

Nothing checked the agent. An agent that could not reproduce a bug, or misread the code, closed a real bug and told Sentry it was gone. A later recurrence would reopen it, but a rare bug can take weeks to recur, and Sentry's own unresolved list lost it in the meantime.

0076 had a real reason for closing on the verdict: on 2026-10-24 nine critical site-watch reports stayed open for days after their pages loaded again. That case has its own evidence (the site watch loads the page again), so it does not need the agent's word.

## Decision

An `already_fixed` verdict closes a report, and resolves its Sentry issues, only with one of these proofs:

| Proof | Where it is checked | What it means |
| --- | --- | --- |
| Site-watch re-check | `agent-verdict.ts` `findAlreadyFixedProof`; and `site-watch-poll` when a filed page loads cleanly again (`confirmAlreadyFixedBySiteCheck`) | Every watched page of a `site_watch` report loaded cleanly after the report was filed |
| Code-audit recheck | `mushi work` (`work-recheck.ts`), before any agent run | The report's own deterministic check no longer reproduces on the base branch. Unchanged from ADR [0065](0065-code-audit-root-cause-identity.md) |
| A named commit | Server: `findAlreadyFixedProof` reads the commit from the app's connected GitHub repos. `mushi work`: `namedCommitProof` reads it from the local clone | The commit is on the default branch, was committed after the report was filed, and changes a file the report or its diagnosis names (a path, or a distinctive file name; `index.ts` and the like do not count) |

The rules for a named commit live in `_shared/already-fixed-proof.ts`. The CLI keeps a byte-identical copy (`packages/cli/src/commands/already-fixed-proof.ts`, MIT; the server is AGPL and never imported); the server suite checks they match.

Without proof the verdict is **parked**: "says fixed, waiting to confirm".

- The report keeps its status. The bug page already reads the verdict as "The coding agent says this is already fixed. Check it, then close the bug.", and the Fixes page offers **Mark fixed** and **Dismiss** to a person.
- The attempt gets a `fix_events` row, "Says already fixed, waiting to confirm", naming what was missing (no commit named, commit older than the report, commit not found, and so on).
- Each linked Sentry issue gets one comment saying the agent thinks it is fixed and nothing has confirmed it, so the issue stays open. It is claimed once per issue through `sentry_verdict_notes` like the other verdicts (migration `20261202160000` adds `already_fixed` to that table's check).
- No new report status. The dispatcher already skips a report whose latest attempt holds an agent verdict, so a parked report does not burn agent runs.

Where each path now stands:

- **Cloud agents, MCP and `mushi work`'s PATCH** (`applyNoPrVerdict`): proof, else park.
- **A PR the verdict waited for closes unmerged** (`applyDeferredAlreadyFixed`): the agent's reason is read back from the attempt; proof, else park.
- **Sentry verdict backfill**: passes the agent's reason; proof, else park.
- **`mushi work` local close**: `gone` only with a proven commit. Otherwise the run ends as `verdict` and says what was missing.
- **A `gone` claim** (`POST /v1/worker/claims/:id/done`): a claim with no fix attempt is a code-audit recheck and closes as before. A claim naming a fix attempt is an agent's verdict; the server checks the named commit itself and leaves the report open without proof.
- **Site watch**: when a filed page loads cleanly again, a parked verdict on its report is confirmed and the report resolved, once all its pages are clean.

## Consequences

- An agent's mistaken "already fixed" no longer closes a bug or hides it in Sentry. A correct one closes as soon as the evidence exists, or waits for a person.
- A repo Mushi cannot read on GitHub (no App installation, no token) cannot prove a commit on the server. Those verdicts stay parked for a person; `mushi work` still proves them locally for its own non-daemon close.
- More reports wait in "Needs you" with an `already_fixed` verdict. That is the honest state: an agent said so, nothing confirmed it.
- Rollback: revert the proof check in `resolveAlreadyFixed`; the migration's `already_fixed` value in the check is harmless to leave.
