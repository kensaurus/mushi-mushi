# 0121. Every path that starts a coding agent asks the same questions

Status: Accepted (2026-12-05). The lead of the 2026-12-05 run asked for it after an independent
audit of the fix pipeline; the owner delegated design and approval to the lead and its agents.
§2's bar (`CONFIDENT_DIAGNOSIS_MIN`) is superseded by [0134](0134-fix-offers-follow-what-shipped.md):
a certified kind of report, still with no pass for a person's report.
Date: 2026-12-05

Amends ADR [0075](0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md) §5 (the
autonomy dial) and ADR [0092](0092-automatic-safety-stops.md) (who asks the safety stops).

## Context

An audit of the pipeline on 2026-12-05 found four ways work reached a coding agent that the
rules were meant to stop:

- "Pause: Coding agents" stopped fixes and lanes, but not the agents that push to a fix's
  branch afterwards: review follow-ups, CI repairs, merge-queue conflict agents, local
  follow-up rounds, the Cursor plugin, skill-pipeline steps and the story-map refinement.
- A report sent through the public widget skipped the confidence brake: "a person sent it"
  counted as a confident diagnosis, whatever Mushi's own confidence was.
- No step asked whether a report was about code at all. A widget report saying a Thai tone
  was wrong became a code change that only the AI review caught (the tone was right).
- `autofix_mode` NULL with `autofix_enabled` true read as "Draft fixes for confident
  diagnoses", so eight apps drafted fixes on their own without anyone choosing that position.
- A Cursor agent with no model ran `composer-2.5` (a built-in default, also the column's
  default) or the account's default, and most claims recorded no model, so the model record
  (ADR 0102) could not demote anyone.

## Decision

1. **One pause for every agent.** Each path that starts or resumes an agent that pushes code
   asks `safetyCheck(project, 'fix')` first: fix-worker and lanes (already), review
   follow-ups and CI repairs (the row waits as `paused`), merge-queue conflict agents (the
   row waits, no cap slot used), local follow-up rounds (409 with the reason, nothing
   claimed), the Cursor plugin and skill steps (logged or failed with the reason), and the
   story-map refinement (skipped).
2. **No pass for a person's report.** A report needs a diagnosis at least
   `CONFIDENT_DIAGNOSIS_MIN` sure before Mushi starts a fix on its own, whoever sent it. The
   owner's own test sample from the console is the one exception.
3. **Content is not code.** A report that says a fact, a price, a date or opening hours,
   legal or tax wording, a translation or what a plan includes is wrong is a content claim
   (`_shared/content-claim.ts`): Stage 2 labels it (`contentClaim`), and a sentence of the
   report that names such content and says it is wrong counts too. It never goes to an agent
   on Mushi's own initiative, in any position of the dial: not automatic dispatch,
   spend-down, a lane picking open reports, nor the Cursor plugin. A person may still queue
   it or start a fix.
4. **A lane picks only sure code bugs on its own.** An open report a lane takes without a
   person queueing it needs the same confidence and must not be a content claim. A queued or
   promoted report was a person's decision and still goes.
5. **NULL is the safe position.** `autofix_mode` NULL reads as "Draft a fix when I ask"
   (`on_request`) when `autofix_enabled` is true, never "confident". Fixes start on their own
   only after a person picks that position in Settings. This replaces 0075 §5's "existing
   projects keep their setting" for projects that never chose one.
6. **No model nobody chose.** There is no built-in Cursor model. A Cursor agent with no model
   is refused with a reason the console shows (`no_model` on follow-ups, a blocked conflict
   row, a failed fix or skill step); a model the key does not list is refused as before. The
   column `cursor_default_model` has no default. Every claim records its model: fix, conflict,
   audit and combined-fix children; a lane with no model records "<agent> default". A worker
   that falls back to another agent or model sends `ranAs` with the outcome: the claim then
   names what ran and keeps the lane's ask (`asked_model`, `asked_agent`), the fix's model
   follows, and the console reads "ran on X (lane asked for Y)".

## Consequences

- Apps whose dial was never set stop drafting fixes on their own until a person chooses
  "Draft fixes for confident diagnoses" in Settings > General. That is the intended change.
- Fewer widget reports are fixed without a person; each skipped one says why on the report.
- The content classifier errs toward a person looking first: a false hit costs a click.
- `@mushi-mushi/plugin-cursor-cloud` 0.7.0 requires `model`.
