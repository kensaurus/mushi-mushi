# 0132. A high-risk AI fix merges only after a person read its diff

Status: Accepted (2026-12-08). The owner decided that a high-risk AI fix must not merge until a
person has actually read its diff, and said an ADR may be overturned when a better design fits.
Date: 2026-12-08
Serves promise: N6 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))

Amends ADR [0124](0124-promise-measure-adjust-record-decisions-and-show-what-a-fix-asks.md) §9
("show only: nothing reads the attention to merge") and its Consequence "a missing table never
fails a merge", **for high-risk changes only**. It also departs from ADR
[0122](0122-hosted-changes-ship-in-rings-with-a-widget-switch-and-one-step-rollback.md) §2 for this
one gate: it ships without a release flag (see Rejected). Everything else in 0124 holds: the decisions and
the attention stay records, and the expectation contract stays show only. Builds on ADR
[0088](0088-every-merge-path-same-gates-and-a-person-approves-agent-merges.md) (every merge path
runs the same gates) and ADR [0102](0102-quality-gate-and-rollback-for-ai-made-fixes.md)
(`changeRisk`).

Code: `_shared/diff-read-gate.ts` (pure decisions), `_shared/diff-read-db.ts` (the one reader),
`_shared/gated-merge.ts`, `merge-queue/index.ts` and `train.ts`, `_shared/pr-check.ts` and
`pr-check-db.ts` (folds), `_shared/fix-supervision.ts`, `api/routes/fix-attention.ts`
(`GET /v1/admin/fixes/:id/diff`), `api/routes/query-fixes-repo.ts` (`diff_read` on the fix
timeline, `supervision` on the Fixes queue). Console: `MergeFixPreflight.tsx`,
`FixDiffReader.tsx`, `FixSupervisionStrip.tsx`, `lib/fixViewAttention.ts`.

## Context

ADR 0124 started recording who decided each fix and whether anyone looked at it. It found that
90% of shipped fixes were decided by fold agents and that nothing recorded whether a person read
a fix PR at all. 0124 kept the record show only on purpose, so the baseline would not learn the
fold agents' taste as the user's trust.

A record does not stop a sign-in or payments change from merging unread. Mushi's checks read
screens, rules and risk. None of them reads whether the change is right (0124 §7 says so beside
every review time). For a change that can lock users out, charge them wrongly or delete their
data, the owner wants a person's eyes on the diff before it merges, on every path.

## Decision

1. **Which changes need a read.** A fix attempt's PR whose live diff, on the head being merged:
   - has high risk (`changeRisk`, ADR 0102). That already covers the 0124 §7 list (sign-in,
     permissions, payments, secrets, a migration) and the other high areas: CI, dependencies,
     agent instructions, check config, security headers, access rules, server functions, deploy
     config. A file list Mushi could not read in full counts as high. Since 2026-12-23 also settings that
     start programs and a key in any file (ADR [0154](0154-files-that-steer-agents-and-keys-wait-for-a-person.md)); or
   - deletes data: an added line with `DELETE FROM`, `TRUNCATE`, `DROP TABLE/SCHEMA/DATABASE/
     COLUMN`, an ORM delete (`.delete()`, `.delete({…})`, `deleteMany`, `deleteOne`,
     `destroy`) or `rm -rf`.

   The gate reads the live diff, never the stored expectation contract, which can be missing or
   older than the head.
2. **What counts as a read.** Either of these, about **the head being merged** (the merge is
   pinned to that head, so a read of an older commit is not a read of this diff):
   - a person's console view of the fix that lasted at least a minute (`fix_attention_events`,
     `console_view`, actor `person`, dwell bucket `lt5m`, `lt15m` or `ge15m`). Under a minute
     (`lt1m`, `lt10s`) does not count;
   - a person's GitHub review (any state but dismissed) or review comment on the PR. The gate
     reads `GET /pulls/{n}/reviews` live, because the App does not get review webhooks yet, and
     records what it finds.

   Bots, Mushi's own AI review and automation never count. A console view under a headless user
   agent is now stored as automation, like `navigator.webdriver`.
3. **Where it is enforced.** In `gatedMergePullRequest` and `gatedTrainMerge`, which every merge
   goes through (ADR 0088):

   | Path | How it is held |
   |---|---|
   | Console merge, CLI `mushi fixes merge`, MCP `merge_fix` after approval | `gatedMergePullRequest` as the person |
   | An API key's merge request (`checkOnly`) | Not refused by this gate: the person who approves runs the merge as themselves, through this gate |
   | fix-verifier's verified merge, the merge queue's single merge | `gatedMergePullRequest` as service |
   | Release trains (merge queue; Decide for me queues into it) | Each member in `gatedTrainMerge`, and before the train is built (`quality` dep in `merge-queue/index.ts`), so an unread member waits as blocked instead of rebuilding the train every tick |
   | A fold PR merged from the Pull requests page | Each Mushi fix it lists ("Mushi report:" lines, ADR 0123) that needs a read needs its own, on the member's own head; a member with no stored contract takes the fold's own diff |
   | A fold PR a fold agent merges on GitHub | The Mushi check's folded-fixes item fails for an unread high-risk member (by its stored contract) |
   | SDK upgrade and UX run merges | Mushi wrote these PRs; they carry no fix (`listsNoFixes`) |

   **Nobody is left stuck after the read.**
   - *Merge queue.* A row the gate blocked is re-checked on later runs, as every blocked row
     is. A read also moves it back to `queued` at once (`requeueAfterRead`): from the console
     view, a review webhook, or a GitHub review found while reading the fix. So it takes its
     repo's next turn instead of waiting behind the few blocked re-checks a run makes. Only
     rows this gate blocked move.
   - *Approvals.* Approving a key's merge request before the read answers 409 `DIFF_NOT_READ`
     with the reason and **Open the diff to review** (the bug's page, where the merge dialog
     shows the diff). The request keeps waiting, so the same person approves it after reading.
     If the live gate refuses only after the claim (no stored contract, or the live diff is
     riskier than the stored one), the row turns failed with the reason and that link stored
     on it.
4. **Refusal.** Code `DIFF_NOT_READ` with one plain next step: "Open the diff and read it before
   merging this change: it touches sign-in. A review on GitHub counts too." It is **never
   overridable**. An owner's "merge anyway" with a reason is exactly the rubber stamp this rule
   stops.
5. **Fail closed.** A missing or unreadable `fix_attention_events` table is no evidence, so a
   high-risk change is refused with `DIFF_READ_UNAVAILABLE`. A GitHub review read live still
   counts then. This reverses 0124's "missing table = not recorded, never fails a merge" for the
   high tier only.
6. **The console.** The merge dialog reads `diff_read` (`required`, `read`, `via`, `areas`) on
   the fix timeline. While a read is needed, the merge button waits and one line says
   **Needs you** with "Open the diff to review". That opens the diff in place
   (`GET /v1/admin/fixes/:id/diff`). After a minute open and visible, the view sends its one
   request, and the button unlocks when the server agrees. Opening the dialog first sends any
   view of the fix that is still open, so a person who already read the fix's detail is not made
   to wait. This changes 0124 §4's "one request when the view ends, never on a timer" in two
   places: the diff view ends itself at one minute, and the merge dialog may end an open view
   early. It is still one request per view, with no name.
7. **Supervision, show only.** The Fixes queue shows the last 30 days, from `fix_decisions`,
   `fix_attention_events`, `fix_attempts` (`agent`, `regressed_at`) and `fix_merge_gates`, with no
   new tables:
   - fixes shipped (merged or folded) with no person's read before the decision;
   - decisions by person, fold agent, Mushi policy and external;
   - shipped fixes the regression watch flagged (ADR 0035);
   - the share of shipped fixes a person made themselves. A hand fix is an attempt with
     `fix_attempts.agent = 'outside'`: a person's own pull request that names the report
     (`outside-fix-pr.ts`). Every other agent counts as AI. Such PRs are adopted only in the
     `outside_fix_pr_adopt` ring, a "Copy fix prompt" PR may have been written by the person's own
     AI editor, and a bug closed without a PR is not counted;
   - regressions of AI fixes against hand fixes, each over the shipped fixes the regression watch
     followed (a merge row in `fix_merge_gates`). A PR a person merged on GitHub is not watched.
     Under 10 watched fixes the cell says "few" beside the count, and never shows a percentage.

   A number the server could not read says "Not checked yet". Nothing reads these numbers to
   merge, hold or dispatch.

## Consequences

- High-risk AI fixes that merged on their own before (a verified merge, a train) now wait for a
  person's read. With fold agents deciding 90% of shipped fixes, this is the intended brake, and
  more high-risk fixes will sit in Needs you.
- Fold PRs on GitHub carrying an unread high-risk member get a failing Mushi check, in every
  app at once. Unlike the fold quality reason (`pr_check_fold_quality`, for every app since 2026-12-24), it has no ring flag.
- Upgrade note: What's new, 2026-12-08 entry ("A high-risk AI fix waits until a person reads its
  diff").
- The api function gains one small module (it already bundled `gated-merge.ts`). The diff
  endpoint and its attention write live in api-more.
- A read expires with the 90-day attention rollup (`fix_attention_daily` has no attempt id). A
  fix older than that needs reading again before it merges.
- Known gaps, stated rather than hidden:
  - **An agent driving the owner's own Chrome looks like a person.** It sets neither
    `navigator.webdriver` nor a headless user agent, so its minute with the diff open counts as
    a read. The same holds for a GitHub review submitted with the owner's own token. This is
    inherited from ADR 0124 and is not closed here.
  - A minute open is not proof of reading. It is a floor, not a guarantee.
  - A fold merged directly on GitHub is stopped only if the repo requires the Mushi check.
    Otherwise the failing check is a visible warning.
  - The fold check uses each member's stored expectation contract. A member from before
    2026-12-07 has none, and the GitHub-side check then does not judge it. Mushi's own fold
    merge falls back to the fold's diff.
  - A change that deletes data in a way the patterns do not name (a raw SQL string built at run
    time, a cloud SDK call) is judged on its other risk only.
- Rollback: remove the `diffReadGateForPr` and `foldDiffReadRefusal` calls from
  `gated-merge.ts`, the precheck in `merge-queue/index.ts` and the fold reason in `pr-check.ts`.
  No schema changed.

## Rejected

- **An owner override with a reason.** Every other merge gate has one (ADR 0088 §2). This one
  exists because a reason is not a read.
- **Using the stored expectation contract for the merge decision.** It can be missing or about
  an older commit. The live diff on the merged head is the only thing worth gating on.
- **Counting any console view, or a view under a minute.** Opening a page is not reading a diff.
  0124's buckets already separate under a minute from a minute or more.
- **Delegate reviewers, or counting a fold agent's merge as a read.** 0124's decision holds: only
  a person counts.
- **Refusing an API key's merge request before an approval exists.** A person who approves runs
  the merge through this gate anyway. Refusing first would only hide the request from the person
  who can satisfy it.
- **A release flag (ADR 0122 §2), for the gate or the fold check.** 0122 asks for one on any
  change to how Mushi merges, and 0124 §8 and the fold quality reason followed it. Here a flag
  breaks the rule it would carry: 0122 says every flag read failure falls back to today's
  behaviour, and today's behaviour is "merge unread", so a failed read would open the gate. The
  owner's rule is also "any path", and a ring-0 soak would leave every other app open for at
  least a day. The departure is for this gate only; the lead may still ask for a flag whose
  failure keeps the gate closed.
