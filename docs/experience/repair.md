<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# How a breakdown gets repaired

[breakdowns.md](breakdowns.md) says *what* broke. This says *who noticed, who fixed it, how,
when, and what the person was told*. The two are independent: any breakdown can be repaired by
any path (in conversation analysis, repair mechanisms work the same whatever the trouble was), so
they are recorded on separate axes.

## Axes

| Axis | Values |
|---|---|
| Who noticed first | `user` · `system` · `agent` · `owner` · `other_user` |
| Who fixed it | same values |
| Path | `self_in_place` (retry, undo, fix the input) · `guided` (the app shows how and the person does it) · `fallback` (another route keeps the flow, e.g. save offline) · `auto` (the system fixes it) · `agent_fix` (an AI fix PR) · `owner_fix` (a person fixes the code) · `escalation` (support) · `none` |
| When | `immediate` (same action) · `same_session` · `later` · `never` |
| What the person saw | `silent` · `acknowledged` (told it was fixed) · `narrated` (told what happened and why) |

In Mushi these are derived, not typed in: from `bug_state`, `fix_decisions` (who decided, ADR
0124), the live check (`fix-live.ts`) and the notifications actually delivered.

## Order of preference

1. Prevent it: contracts, lint, types.
2. The person fixes it in place: undo, retry, correct the input.
3. The app notices and guides the person to fix it.
4. A fallback keeps the flow going (offline save, background job).
5. The system fixes it automatically, and says so.
6. An AI or a person fixes the code later, and the reporter is told what happened.
7. It cannot be fixed: say so honestly and show how to get help.

People strongly prefer to fix their own trouble in the flow, so 2 beats 6 even though 6 is the
impressive one. An AI fix is the slowest repair from the person's side.

## Tell the truth about "fixed"

The person is told "fixed" only when it is true for them:

- At merge, the reporter hears "We merged a fix for your report. We'll tell you once it's in the
  app."
- When Mushi sees a production deploy containing the fix (`fix-live.ts`), the reporter hears
  "fixed" and is asked to confirm.
- An app that never reports deploys cannot prove Live. Seven days after the merge the reporter is
  told plainly: "A fix was merged 7 days ago. Does it work for you now?"
- A report closed because another change fixed it links to that change.

## Usual paths by breakdown

| Code | Default repair | Example |
|---|---|---|
| `ack` | in place | Pressed state within 100 ms; on failure, a retry button. |
| `wait` | fallback + auto | Move it to the background and notify when done. |
| `con` | auto | Restore the draft and position after sign-in. |
| `reg` | guided | "Changed on another device: which one do you keep?" |
| `dup` | auto, acknowledged | Merge duplicates and say so. |
| `exp` | in place | Ten seconds of undo. |
| `mis` | owner or agent fix | One source for the number; meanwhile show "last checked at". |
| `dead` | guided | Follow the error's recovery type to a next step. |
| `void` | guided | "Nothing here yet. Add one." |
| `lang` | owner fix | Glossary, display names. |
| `hab` | guided | "This moved to the top right." |
| `body` | owner fix | Size, contrast. |
| `other` | in place | Undo what the AI did. |

## Metrics

- Self-repair rate: share of breakdowns fixed by paths 2–3.
- Time to repair, by "when".
- Reporter told: share of agent and owner fixes where the reporter got the narrated notice.
- Recurrence: the same breakdown on the same journey again after a repair.

## The people who repair

The owner, often one person maintaining several apps, repairs too. Their load is part of the
experience: Home's "Needs you" stays capped, fixes with the same cause are decided once, and
reporter notices go out without the owner lifting a finger.
