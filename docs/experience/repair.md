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

In Mushi Mushi these are derived, not typed in. The view `report_repair` (migration
`packages/server/supabase/migrations/20261215100000_report_repair_view.sql`) derives them for
every report from what is already stored, so nothing is stored twice. The same rules live in
`packages/server/supabase/functions/_shared/report-repair.ts`, tested without a database; a
Postgres test runs the view against the same cases. The bug page shows them under "Felt · Broke ·
Saw" (`apps/admin/src/components/report-detail/RepairTrail.tsx`) once the report is fixed or closed.

| Axis | Derived from |
|---|---|
| Who noticed first | `reports.reporter_kind`: end user → `user`, team member → `owner`, agent → `agent`, machine → `system`. Empty for rows stored before 7 Dec 2026 with no kind. |
| Path | A fix attempt that reached the default branch (`fix_attempts.shipped_at`) → `agent_fix`. Fixed, resolved or verified with no such attempt → `owner_fix` (someone on the team marked it fixed). Dismissed → `none`, except a duplicate, spam, a false alarm, sample data or a report moved to another app: that was no breakdown, so no repair. Reopened or still open → empty (not repaired yet). |
| Who fixed it | `agent_fix` → `agent`, `owner_fix` → `owner`. Who merged or folded the fix is kept apart, from `fix_decisions` (ADR 0124). |
| When | `agent_fix` and `owner_fix` → `later`; `none` → `never`. The time is when the fix was live (`fix-live.ts`), else shipped, else marked fixed or closed. |
| What the person saw | Only an end user's report, from notices that reached the reporter themself, in the app or by email or push (sent, not held or failed; a follower's copy does not count). A fix: `merged` and then `fixed` or `released` → `narrated`; one of them → `acknowledged`; none → `silent`. A close: a closed notice → `acknowledged`, else `silent`. |

A report only proves the code paths. The in-app paths (`self_in_place`, `guided`, `fallback`,
`auto`), `escalation`, `other_user` and the times `immediate` and `same_session` leave no report, so
the view never emits them; they come from Signals and journey data. The reporter notices are
templates that say what happened, not why, so `narrated` here means told each step: a fix was
merged, then it is in the app.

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

The person is told "fixed" only when it is true for them, and inside Mushi Mushi a fix is **Live**,
not fixed, until it is proved to work (E4, [ADR 0139](../adr/0139-fixed-means-confirmed.md)): the
reporter confirmed it, a production acceptance check made from the report passed, a re-run of the
check that found it passed, or (kinds with a stop signal) the signal stopped for 72 hours after the
fix went live. Only then does the console say **Confirmed**.

- At merge, the reporter hears "We merged a fix for your report. We'll tell you once it's in the
  app."
- When Mushi sees a production deploy containing the fix (`fix-live.ts`), the fix is Live. The
  reporter hears "The bug you reported is fixed in the app. Tap to confirm it works for you." That
  notice is its own surface (ADR 0139 §4): it asks for the confirmation that makes E4, and the
  console names it "Fix is in the app".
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
