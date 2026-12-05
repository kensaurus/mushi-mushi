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
     merge-base and head in its sandbox and captures the same pages; a page
     holds when it fell by the app's hold line (2 by default) on two
     judgments of each side, when it stopped loading, or when it **fell below
     the app's floor** (`screens_floor`, 6 by default; 0 = no floor): base
     at or above the floor, head under it, by more than the noise (1 point).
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

   In block mode, Hold and Not checked stop a merge wherever "Mushi check" is
   a required check, and the console's own Merge button (ADR 0088) refuses
   both whether or not GitHub requires it.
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
   ("Accept the new Checks permission for the Mushi GitHub App"), never
   dropped silently.
6. **Setting per app**, under Fixes → Automation: **Mushi check on pull
   requests: Off / Report only / Block** (default Off for every app, so no
   customer repo gets a new failing check unasked), and the screens floor.
   Every change needs a reason and is audited (`pr_check.mode_changed`).
   Making the check *required* stays a GitHub ruleset setting: the console
   links to the repo's ruleset page and reads the required checks back to say
   whether "Mushi check" is required. Mushi asks for no Administration
   permission for this.
7. **The GitHub App needs `checks: write`.** A new job scope `pr_check`:
   contents:read, pull_requests:read, checks:write. Adding the permission to
   the App asks every installation to accept it; until one does, its checks
   are computed and shown in the console with the line from point 5.
8. **The rules run outside the server too.** `node scripts/mushi-check-diff.mjs
   <base>..<head>` runs the same static rules on a local diff and prints the
   same outcome, so a release that ships a change to this check can be
   checked by the code it ships before it merges.

## Consequences

- Every connected repo's PRs get one more check when its app turns it on;
  Mushi's own repo first (block), then each app.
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
- Capturing a fork's screens in the sandbox: the sandbox was built for code
  Mushi's own agents wrote (ADR 0112); a public repo would let anyone start
  installs and AI spend on the owner's worker.
- Reading the new policy columns with the gate's own: a function deployed
  before their migration would read none and turn the fix gate off.
