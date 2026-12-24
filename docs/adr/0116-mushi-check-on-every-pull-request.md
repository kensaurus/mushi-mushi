# 0116. "Mushi check" runs on every pull request of a connected repo, not only on Mushi's own fixes

Status: Accepted 2026-12-05 by team-lead (Claude) under the owner's delegation
("proceed and decide and approve all for me"; 2026-12-05: "shouldnt this be
handled by mushi … why are we allowing mushi to regress apps and websites?").
Date: 2026-12-05

Amends: ADR [0102](0102-quality-gate-and-rollback-for-ai-made-fixes.md) (the
gate's screens and design checks now also run on pull requests Mushi did not
write) and ADR [0112](0112-score-a-fixs-screens-on-its-branch.md) (a branch
capture's subject is a fix *or* a pull request; a page that falls below the
app's floor holds). Uses ADR [0088](0088-every-merge-path-same-gates-and-a-person-approves-agent-merges.md)
(per-job GitHub tokens; the console merge runs the same gates) and ADR
[0099](0099-the-console-is-flat-ruled-and-dense.md) (the design rules this
check reads). Related: ADR [0047](0047-agent-prs-run-ci-only-after-review-approves.md)
(drafts run nothing).

Code: `_shared/pr-check-rules.ts` (pure: comprehension, destructive-action and
cross-app rules on a diff), `_shared/pr-check.ts` (pure: the verdict and the
GitHub check run's words), `_shared/pr-check-db.ts` (read the PR, store,
queue screens, post and override), `webhooks-github-indexer` (`pull_request`
and `check_run.rerequested`), `ci-sync` (finishes checks whose screens came
back, and expires the ones no worker took), `api/routes/pr-checks.ts`
(api-more), `api/routes/pull-requests.ts` (the console merge reads the
verdict), console `components/repo/MushiCheckLine.tsx`,
`components/fixes/PrCheckSettings.tsx`; migration
`20261205300000_pr_checks.sql`; `scripts/mushi-check-diff.mjs` (the same rules
on a local diff). Tests: `pr-check-rules.test.ts`, `pr-check.test.ts`,
`pr-check-db.test.ts`, console `MushiCheckLine.test.tsx`,
`PrCheckSettings.test.tsx`.

Amended 2026-12-24 by ADR [0157](0157-each-step-of-the-ci-pass-has-a-worker-of-its-own.md): `ci-sync` finishes checks
through `ci-step`, and a large pull request is checked in parts.

## Context

On 2026-12-05 the owner asked why Mushi let its own releases make the console
worse. The causes, with evidence (status `mushi-gate.md`):

1. **The gate only ever saw Mushi's own fixes.** `webhooks-github-indexer`
   answers `pr_not_a_mushi_fix` for any PR without a `fix_attempts` row, and
   the gate is keyed on a fix. `fix_quality_checks` held one row in its
   life; releases #1375 and #1382, written by agents and people, were never
   checked; #1382's head had 12 check runs and none from Mushi.
2. **Screens are scored after a deploy and never block a merge.** "Check
   again after each deploy" was on for 0 of 18 apps (it could not be turned
   on until release 4). Mushi's own console scored 5–7 on all 10 top pages.
3. **Tests check function, not comprehension or blast radius.** The Security
   page's "Made outside your migrations" Fix it starts with the server's
   drops ticked, and a test pins "choice unchanged → the fix starts with no
   reason asked". One Supabase project (`jghcferpoaqntpfqvayf`) backs three
   apps, so one app's drift list holds the other two apps' policies.
   Duplicate sentences, raw identifiers and three status vocabularies passed
   every check, though `docs/DESIGN-SYSTEM.md` already forbids each one.
4. **Branch scoring (ADR 0112) never ran:** 0 branch captures, no app has a
   serve command, and the only live worker runs CLI 0.45.0 (no
   `screens_branch`).

Current practice (2026-12-05): visual and design review tools post a GitHub
check on every pull request, not only on bot PRs; a required check passes only
on `success`, `neutral` or `skipped`, so `failure` and `action_required`
block a merge where the check is required; review tools keep the human
override in their own UI with the reason recorded.

## Decision

1. **One check, on every pull request.** When a connected repo's pull request
   opens, gets a new commit, is reopened or leaves draft, and its app's
   "Mushi check" setting is not Off, Mushi checks that head and posts the
   result as a GitHub check run named **Mushi check** through the Mushi
   GitHub App. Fix PRs get it too. Drafts are not checked (ADR 0047). The work
   runs in Mushi's own functions, so it costs no Actions minutes on any repo.
   GitHub's "Re-run" on the check runs it again; "Check again" in the console
   does too and never waits on a capture that already failed. A PR that was
   open before the check was turned on is checked with "Check this pull
   request now". **A PR from a fork** (its head in another repository) gets
   every static rule, but its screens are never captured on the app's worker:
   that would run a stranger's code (install and serve) on the owner's
   computer and spend the owner's AI budget. Its screens read Not checked,
   "a person looks".
2. **What it checks** (each Pass, Hold, Not checked or Not needed):
   - **Screens** (ADR 0112, any PR): a worker of the app serves the PR's
     merge-base and head in its sandbox and captures the same pages. A Mushi
     fix's PR shares its fix's capture (one worker run per head).
     - Measured signals hold whatever the judge says: the page stopped
       loading, it scrolls sideways now, more console errors, more serious
       accessibility problems (contrast included), a button or link of the
       base is gone. A link with new words on the same address is renamed: a
       note, not a hold (2026-12-23, ADR
       [0152](0152-a-renamed-link-is-a-note-not-a-hold.md)).
       2026-12-22: a console error counts when its words are new, not when
       the same error is printed once more, and the dev server's live reload
       never counts. A base picture taken before the page loaded (the shared
       menu alone) is Not checked.
     - The judge swings by up to 3 on one page with no change (audit-merges,
       2026-12-05: glot "/" 6 → 3 → 8). Each side's score is the **median** of
       its judgments (two per side today, ADR 0112's second look), and a page
       holds only when the median drop is at least the hold line (2) **and**
       larger than the page's own measured spread (this run's repeat
       judgments, and earlier second looks of the same page, 60 days). A drop
       inside the spread, or any drop on a page whose spread is 2 or more, is
       **Not conclusive: the score varies by ±N**, never a pass. A page that
       **fell below the app's floor** (`screens_floor`, 6 by default; 0 = no
       floor) by more than 1 point and more than its spread holds too. This
       applies to fixes (ADR 0102's gate) as well.
   - **Design rules** (ADR 0102's, unchanged).
   - **Easy to understand** (static, added lines of screen code, read against
     the whole head file):
     - the same sentence (6 words or more) twice in one screen file;
     - a raw identifier shown to people (an id, a commit hash, a
       `snake_case` key, an API path, an ERROR_CODE, `{row.id}`-style
       values) outside a `details`/`DeveloperDetails`/disclosure or a code
       element;
     - more than one word for the same status in one screen file (Working
       and Healthy, Needs attention and Broken, Not checked yet and Unknown);
     - a framed box inside another framed box (`border` + `rounded` or a
       `Card`/`Panel` opened inside one).
   - **Destructive actions** (static): a new Delete / Remove / Drop / Revoke /
     Reset / Wipe-style control in screen code holds when its selection
     starts ticked (a `remove`/`selected` set that starts non-empty,
     `defaultChecked`, a delete flag that starts true) or when its file
     asks for no confirmation. Code outside migrations that builds `DROP` /
     `TRUNCATE` / `DELETE FROM` statements to run against a database holds as
     **can act across apps or projects**: a database can back several apps.
   - **CI and workflows** (paths): any change to `.github/workflows/**`,
     `.github/actions/**`, `.github/dependabot.yml`, CODEOWNERS, another CI
     system's config, or git hooks (`.husky/`, lefthook) **always holds for a
     person**, whoever opened the PR, the Mushi App included. Every merge path
     where Mushi merges on its own (merge queue, verified merge, release
     trains, the train PR itself) refuses such a PR in every mode (the merge
     audit: the App changed 8 workflows on hhtp #397, `release-mobile.yml`
     among them, and merged its own PR).
   - **Content facts** (diff): a changed price or currency amount,
     percentage, date, opening hours or time of day, duration or amount with
     a unit (days, seats, credits, GB …) in copy, locale and screen files; any
     change of legal, terms, privacy or tax text (by path); any changed number
     in plan, pricing, entitlement or limit configuration. It holds with each
     fact **side by side** (before → after) in the console and on GitHub. A
     layout gate cannot catch a confident wrong fact. Not detected:
     descriptions of real places, people or companies (no reliable pattern);
     the owner reads those in review.
   - **Folded fixes** (fold, batch and release PRs listing `Mushi report:
     <id>` lines): each report's latest finished AI review. A review that said
     hold or fix first **holds the PR** until its description says how it was
     resolved (a line `Resolved <first 8 of the id>: <what changed>`). A folded
     fix never reviewed is Not checked. The AI review is **not** re-run on the
     folded diff: that is a full review of a release-sized diff per fix; the
     PR's own screens and rules run instead.
   The comprehension rules come from one module shared with the console's
   comprehension guard (`_shared/comprehension-rules.ts`, copied byte for byte
   to `apps/admin/src/lib/comprehensionRules.ts` with a test that fails when
   they differ).
3. **Outcome and what GitHub shows.** Any failed check → **Hold**. Else, a
   screen change whose screens were not compared, or a diff Mushi could not
   read in full → **Not checked**, with every reason. Else **Pass** (a PR that
   changed no screen passes with "No screen changed"). Missing evidence is
   never a pass (ADR 0102).

   | Outcome (console word) | Block mode | Report-only mode |
   | --- | --- | --- |
   | Pass (OK) | `success` | `success` |
   | Hold (Needs you, "Held: …") | `failure` | `neutral` |
   | Not checked (Not checked) | `action_required` | `neutral` |
   | Overridden (OK, "Let through: …") | `success`, "Overridden by … : reason" | same |

   The console and the check run say the console's status words (OK, Needs
   you, Not checked, Running), never a fifth vocabulary; the outcome ids stay
   `pass` / `hold` / `not_checked` in the data.

   In block mode, Hold, Not checked and a check still running stop **every
   merge path that goes through Mushi** (`gated-merge.ts`: the console, the
   merge queue, verified merges, release trains), whether or not GitHub
   requires the check; the one way past is the override on the check (point
   4), never a second override at merge time. Mushi merging on its own also
   waits for a check of the exact head. A merge made on GitHub or with `gh`
   is stopped only where "Mushi check" is a required check (point 7).
4. **Override in the console, never on GitHub.** An owner or admin overrides
   one head with a reason (3–500 characters). Mushi re-posts that head's
   check as `success` with who and why, and writes an audit row
   (`pr_check.overridden`). A new commit is checked again from scratch.
   Every outcome and override shows on Fixes → Pull requests, on the PR's
   row, with its reasons and links to both sides' screenshots.
5. **Never hang a merge.** A check whose screens no worker took within 3
   hours, or whose capture failed, becomes Not checked with that reason. A
   check that could not be posted (the App lacks the Checks permission on
   that installation) is shown in the console with the step to fix it
   ("Accept the new permission on GitHub so Mushi can post checks", with the
   link), never dropped silently; a pass GitHub never saw reads "Not checked
   on GitHub: the app can't post checks yet".
6. **Every shipped fix is watched.** When a fold or release PR merges, each
   fix it ships (closed fix PRs promoted by the release scan) gets its
   `fix_merge_gates` row at the release's merge commit, so the 72 h
   regression watch and the safety stops see it. Before this, 260 of 288
   fixes in 14 days shipped that way and 28 of 288 were watched.
7. **Setting per app**, under Fixes → Automation: **Mushi check on pull
   requests: Off / Report only / Block** (default Off for every app, so no
   customer repo gets a new failing check unasked), and the screens floor.
   Every change needs a reason and is audited (`pr_check.mode_changed`).
   Making the check *required* stays a GitHub ruleset setting: the console
   links to the repo's ruleset page and reads the required checks back to say
   whether "Mushi check" is required. Mushi asks for no Administration
   permission for this. **Order (amended 2026-12-05, below):** (1) the owner
   grants Checks: write and accepts it on the installation; (2) the app runs
   **Report only** and the check posts successfully on one real pull request;
   (3) "Mushi check" becomes a required context in the repo's ruleset, pinned
   to the Mushi App's `integration_id` so nothing else can satisfy it
   (before/after JSON recorded). In Report only, Hold and Not checked post
   `neutral`, so the required context proves the check posted and blocks
   nothing on its verdict; (4) the app switches to **Block** once **both**
   hold: the check posted on at least 10 consecutive pull requests, and no
   hold in that window was judged false by a person. At least 72 hours after
   step 3, and no later than 2026-12-13 for mushi-mushi; each app repo
   follows the same rule from its own first successful post.

   *Amendment 2026-12-05 (team-lead, superseding the earlier order "a week in
   Block, then required, not before 2026-12-13").* Reason: the owner's "why
   are we allowing mushi to regress apps and websites?" A week with the check
   unrequired let a PR merge on GitHub without it ever posting. Requiring it
   first in Report only closes that gap without the risk the old order
   guarded against (a check that blocks on a wrong verdict), and an
   evidence count replaces the fixed week. Until Block, Kensaurus' own agents
   treat any Hold as binding by hand in their release rule.
8. **The GitHub App needs `checks: write`.** A new job scope `pr_check`:
   contents:read, pull_requests:read; checks:write optional (amends ADR
   0088's per-job token table: `pr_check | contents:read, pull_requests:read |
   checks:write`). Adding the permission to
   the App asks every installation to accept it; until one does, its checks
   are computed and shown in the console with the line from point 5.
9. **The rules run outside the server too.** `node scripts/mushi-check-diff.mjs
   <base>..<head>` runs the same static rules on a local diff and prints the
   same outcome, so a release that ships a change to this check can be
   checked by the code it ships before it merges.

## Consequences

- Every connected repo's PRs get one more check when its app turns it on;
  Mushi's own repo first (Report only and required, then Block on evidence),
  then each app.
- Until a worker on CLI 0.46.0 with `screens_branch` and a serve command
  exist for an app, its screen changes come back Not checked, and in block
  mode a person overrides them with a reason. That is the honest state: the
  console says which setting is missing.
- The static rules are patterns, not a renderer: they hold only on the
  shapes above, list each hit with its file and line, and an owner can
  override a wrong hold with a reason. A rule that holds wrongly is fixed in
  `pr-check-rules.ts` with a test, never by turning the check off.
- Fixes keep ADR 0102's own gate (model policy, risk, AI review); this check
  adds screens, comprehension and blast radius on top for every PR.

Rejected:
- A GitHub Action in each repo: it bills Actions minutes on private repos and
  needs a workflow file per repo; Mushi's functions already receive every PR.
- Commit statuses instead of check runs: no re-run button and no rich
  summary; they need a write permission too.
- Not checked as `neutral` in block mode: it would let an unchecked screen
  change merge silently, against ADR 0102.
- Overrides by re-running or by a GitHub comment: no reason, no audit.
- Default On for every app: customer repos would get a failing check they
  did not ask for.
- Re-running the AI review on a fold PR's whole diff per folded fix: a
  release-sized review per fix, on every fold; the hold-until-explained rule
  and the PR's own rules carry the risk instead.
- Single judgments of a screen: the judge's own swing (±3) gives both false
  holds and misses.
- Capturing a fork's screens in the sandbox: the sandbox was built for code
  Mushi's own agents wrote (ADR 0112); a public repo would let anyone start
  installs and AI spend on the owner's worker.
- Reading the new policy columns with the gate's own: a function deployed
  before their migration would read none and turn the fix gate off.

## Notes: Block promotion, 2026-12-06

Measured on production after release 8 (read-only, 2026-12-06 11:30 UTC).
Every app that has Mushi check on is in Report only (`warn`) and ring 0.

| App | Checks done | Posted / errors | Holds | Overrides | Blocking Not checked after the setup-gap change | Serve command | Required in ruleset |
| --- | --- | --- | --- | --- | --- | --- | --- |
| mushi-mushi | 64 | 64 / 0 | 21 | 0 | 12 (19%) | no | no |
| yen-yen | 15 | 15 / 0 | 9 | 0 | 10 (67%) | yes | no |
| Solo Boss | 15 | 15 / 0 | 7 | 3 | 1 (7%) | no | no |
| Cheezu | 10 | 10 / 0 | 7 | 1 | 6 (60%) | no | no |
| tsumagoi | 9 | 9 / 0 | 4 | 1 | 1 (11%) | no | no |
| glot.it | 8 | 8 / 0 | 4 | 1 | 0 | no | no |
| the-wanting-mind | 6 | 6 / 0 | 2 | 0 | 1 (17%) | no | no |
| lets-talk | 3 | 3 / 0 | 1 | 0 | 0 | no | no |

Screens were compared on none of the 57 screen changes. Since release 7.2
(44 checks) 18 still held (41%).

Promotion to Block, per app, needs all of:
(a) the check posts on at least 10 pull requests in a row;
(b) "Mushi check" is required in the repo's ruleset, pinned to the Mushi app,
    for at least 72 hours;
(c) no false holds: every override in the window has a person's reason that
    does not say the rule was wrong (until a "false hold" mark exists, the
    lead reviews each override);
(d) blocking Not checked on at most 10% of posts;
(e) mushi-mushi first, then apps by pull request volume.

Lead decisions (2026-12-06):
1. No promotion by 2026-12-13 unless (a) to (e) hold (owner's sieve rule).
2. The four false holds the overrides showed were already fixed by
   release 7.2: a stale base (Cheezu #433, compare base...head), content facts
   on a date stamp or a code import (Solo Boss #1442), a screen-reader name
   replaced by visible text (tsumagoi #1517), and an override that carries to
   a new head with identical findings (`override_carry_forward`).
3. A setup gap is not a finding. With no serve command, or no recent Security
   scan on a permission change, that item is an advisory Not checked that
   says why and links to the setup step (`setup_gap_off_pr`; for every app
   since 2026-12-24, the flag is gone). It never reads
   OK and counts in the app's screens and policies coverage, which the console
   shows. This narrows the rejection of "Not checked as neutral" above to
   setup gaps only: a capture that failed or timed out, a fork, a scan that
   could not be read and an incomplete file list still block.
4. Hold precision is measured by an independent sample of 40 holds,
   classified by an agent that had not seen these findings. It is labelled
   "agent sample, not human"; the owner can add a human sample.
5. After 2 to 4 are live, mushi-mushi's ruleset requires Mushi check and the
   72-hour clock starts.

Hold sample, 2026-12-06 (agent sample, not human): 40 holds, 71 held items,
read against each pull request's real change. Precision by item, each pull
request and item counted once:

| Item | Right / wrong | Precision |
| --- | --- | --- |
| CI and workflows | 11 / 0 | 100% (by its own rule) |
| Folded fixes | 8 / 0 | 100% |
| Content facts | 10 / 9 | 53% |
| Design rules | 0 / 8 | 0% |
| Destructive actions | 0 / 2 | 0% |
| Easy to understand | 0 / 1 | 0% |

What was wrong: content facts read comments, class and style strings,
arithmetic, link-only edits, moved and vendored code as facts, and paired
unrelated lines; the colour rule matched issue numbers, comments and a
colour already on the line; the screen-reader rule missed deleted elements
and names moved into a child component; the focus rule fired on an element
no keyboard can focus; the destructive rule read SQL-detecting patterns as
SQL builders; one pull request's holds came from a stale base (fixed in
release 7).

Lead decisions on the sample (2026-12-06):
6. Design rules, destructive actions and easy to understand are advisory
   (`pr_check_rules_advisory`; for every app since 2026-12-24, the flag is
   gone): shown, counted, never a hold, until each
   rule's fix has a test built from a sampled false case and a new sample
   shows it precise. A CI change that only moves pinned action SHAs is
   advisory too; any other CI change still holds.
7. Each wrong case above is fixed with a test from its real shape.
8. After release 9, a fresh agent samples 40 new holds. Block stays off for
   every app until the right rate is at least 90%. The re-sample takes only
   checks finished after release 9 is live, one head per pull request (its
   newest, so a PR pushed four times counts once), and every held item
   including advisory findings (`status = 'fail'`, `advisory = true`), so a
   demoted rule can earn its hold back. It reports the right rate per rule,
   as above.

Found on the way: fix-together members had no regression-watch row (56 on
2026-12-05), fixed with a backfill; and a lane past its stop time still
counted as a worker capturing, which is why yen-yen's captures timed out.

Re-sample, 2026-12-07 (agent sample, not human). Only one pull request was
checked after release 10 went live, so the newest head of all 78 checked
pull requests was re-scored with release 10's rules (merged ones against
main just before their merge), plus the 9 stored folded-fix holds: 41 items.

| Item | Right / total | Precision | Block |
| --- | --- | --- | --- |
| CI and workflows | 13 / 13 | 100% | eligible (per app, (a) to (e) still apply) |
| Migrations | 3 / 3 | 100% | too few cases, advisory |
| Content facts | 11 / 15 | 73% | advisory |
| Folded fixes | 4 / 9 | 44% | advisory |
| Design rules | 0 / 1 (a note) | 0% | advisory |
| Overall | 31 / 41 | 75.6% | |

The wrong ones were a plural form's own number, a digit inside a name
(FSRS-6), a unit word put on the same number, a section removed with its
heading, a hold on an older attempt of the same report, a resolution named by
the member's pull request number or kept in a linked draft fold. Release 12
fixes each with a test of its shape; a pinned action bumped to a new major
version now holds. Copy inside a JSX panel or component removed whole from a
screen file the change keeps (#1411: a spend list, a page hero, a setup
funnel) is a note (`pr_check_deleted_copy_note`, for every app since 2026-12-24), the same as copy in a
file deleted whole. A fact edited in a panel that stays still holds, and so
does a cut that is not whole JSX: half a block, one line, data rows, a locale
or MDX block. A panel or file whose line comes back elsewhere in the change in
the same words with another number (a panel extracted into a component, 30
days made 7 on the way) was edited, not removed: it holds, for deleted files
as well as panels. On the same 78 heads, release 12 clears every wrong facts and
folded-fixes item and keeps every right one; only #1411 changed with the
panel rule, its facts item went from 3 held to a note. The two agent samples disagree on glot.it #1710's facts
item (the 12-06 one said right, this one wrong); release 12 follows this one.

2026-12-24: every pull request with a facts hold in the last 30 days was read again with the rule
(469 heads, 169 pull requests held). Gradients, keyframe steps, corner radii, slide offsets, class values in
brackets, HTML comments and `/ 100, years` no longer count: 7 pull requests are no longer held, and each
line that went was styling, a calculation or a comment. Thai dates, and a year alone after a day and month,
now count. New text under a new key in a message file still holds.
A step counts as styling only where CSS stands, so "Save 50% {plan.name}" stays a fact. A change with a legal, plan,
copy or screen file GitHub sent no diff for says "not all read", never "none changed".
