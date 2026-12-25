# 0129. Bug guards: a proven test per fixed bug, protected on later pull requests

Status: Accepted (2026-12-07). A dev tester asked, through the owner, that "bugs found in Mushi and
fixed could be added to the coverage tests, so the app doesn't regress again". The lead assigned it
for release 12 and approved this record on 2026-12-07 under the owner's delegation, deciding the
person's-PR rule (§2) and the back-fill (§1). Design and research: `status/regression-from-bugs-research.md`
(2026-12-06).
Date: 2026-12-07

Amends [0083](0083-proof-for-every-agent-kind.md): an app may require a proven guard on its fixes
(`guard_policy = require`). The default stays 0083's: proof is shown, not required.
Extends [0127](0127-mushi-check-reads-migrations-tests-and-the-api-and-caps-waiting-asks.md) §2 with
the same split for a **registered guard**: a pull request an agent or Mushi opened that deletes, skips
or weakens one holds; on a person's pull request it is a note that names the guard and the bug it
protects, until measured precision earns it a hold.
Follows [0122](0122-hosted-changes-ship-in-rings-with-a-widget-switch-and-one-step-rollback.md) (four
ring-0 flags) and [0124](0124-promise-measure-adjust-record-decisions-and-show-what-a-fix-asks.md)
(nothing loosens on its own). Keeps [0035](0035-verified-fixes-merge-on-proof-not-on-a-verdict.md)'s
rule that Mushi never runs a host's tests itself, and its 72-hour watch and revert rules unchanged.

## Context

Mushi already has most of the parts, but nothing joins them:
- Every fix agent is asked to write a test that fails first (`fix-agent-contract.ts`, 0083).
- The host's `mushi-verify` workflow proves fail-to-pass. Since release 10, a run counts as failing without
  the fix only when it reached an assertion (`verify.mjs` `judgeBaseRun`).
- Weakened tests are held on Mushi's own fix pull requests (0127 §2).

Four links are missing:
1. **No record says "test T guards bug R".** The proven test files sit in `fix_merge_gates.gates` jsonb,
   so nothing can answer "is this bug still guarded?".
2. **Nothing protects T later.** A person's pull request may delete or skip it, and that is only a note.
   An agent's pull request may change its expected value, which nets zero assertion lines and passes.
   A Playwright healer, or an agent "fixing a red test", is the usual way such a test dies quietly.
3. **A recurrence is not tied to the fix.**
   - A Sentry or CloudWatch issue that fires again reopens the report, but says nothing about the fix
     attempt or its test.
   - A widget report has no error fingerprint, so only the embedding match can say "this came back".
   - "It came back while its guard still passed" is the clearest sign of a lax test, and it cannot be
     computed today.
4. **UI bugs rarely get a test.** The fix packet sends `reproduction_steps` but not `repro_timeline`.
   The "Generate a regression test" draft is a separate PR that cannot be proven, and its QA story runs
   on a runner that skips it.

## Decision

### 1. A guard is a proof record, not a file name
A **guard** is a test that the host's verify run saw fail on the bug's code and pass on the fix's code,
bound to one report. It lives in a new table, `bug_guards`, with:
- the report and fix attempt;
- the repo and test path (and test name, when the run reported one);
- the proof commits;
- the source: `ci_verify`, `local_red_green` or `retro_verify`;
- `reason_checked`: the base run failed on an assertion, not on a load error;
- the state: `active`, `lax_suspect` or `retired`.

Rules:
- **Only a proof creates a guard.** A marker or a file name never does: an agent could tag an unrelated
  passing test.
- **The registry is written after a fix ships,** in fix-verifier's existing tick (no new cron): the fixes
  shipped in the last day (`fix_attempts.shipped_at`, set by every merge path: the GitHub webhook, a
  console merge, ci-sync, a release ship, combined members) that have no guard yet get the passing
  `fail_to_pass` gate's test files from their `fix_merge_gates` rows. Insert-only and idempotent, at most
  100 fixes a tick. It lives outside `finalizeFixMerge` on purpose: that function is in the api function,
  which has no upload room for it.
- **`reason_checked`.** The verify action adds `reason_checked: true` to its result (schema 1, additive
  and optional) when `judgeBaseRun` ran. An older action's result reads `false`, and the console says
  "proven by exit code only".
- **A marker is only a pointer.** It is a comment `mushi-report: <uuid>` on or above the test, and for
  Playwright the `@mushi-guard` tag plus an annotation of type `mushi-report`. It lets a person see why
  the test exists, and lets Mushi follow the test through a move. It never counts as proof. Test names
  describe the behaviour, never "regression for 1a2b" (the rustc test guidance).
- **Back-fill is a data step, not a migration** (lead, 2026-12-07). After release 12 deploys and the
  load freeze lifts:
  - one insert-only step into `bug_guards`, from merged attempts with a recorded passing `fail_to_pass`
    gate;
  - a pre-count first, and it aborts if the count it inserts differs;
  - a rollback note (delete the rows it marked).
  An exit-code-only proof gets `reason_checked = false` and shows as such. A guard is never inferred.

### 2. Mushi check holds a pull request that drops a guard (flag `pr_check_bug_guards`)
A new item, `guards`, intersects the pull request's files with the repo's active guards. It is static:
- it runs no code;
- it costs no Actions minutes;
- it runs on fork pull requests too.

It finds:
- **a guard's file is deleted.** A rename (`status: renamed`, `previous_filename`) is followed, not held,
  and the registry path moves when the pull request merges. A pure rename has no patch (0 changed
  lines) and is followed too; a rename with edits GitHub did not send stays Not checked;
- **a skip, focus, `fixme` or `todo` marker is added** in a guard's file;
- **assertions are removed.** Assertions are compared with whitespace removed, as multisets, so
  re-indenting or moving a block changes none. For any pull request, more assertions gone than new in a
  guard's file is a finding. For an agent's pull request, **any assertion gone** (changed) is one,
  because changing an expected value nets zero;
- **the marker is removed** while the test stays.

Who opened the pull request decides what a finding does (lead, 2026-12-07; the 0127 §2 split):
- **An agent or Mushi:** it holds. An agent never gets to weaken a guard.
- **A person:** an advisory note that names the guard and the report it protects. It never stops a merge.
  It becomes a hold for people only when measured precision reaches 90% or better over at least 10 cases
  (the sieve rule), by a later reviewed change.
  - People delete tests for good reasons: DC2 deleted 7 tests along with their dead features, all
    legitimate.

A person retires a guard with **"Feature removed"** (with a reason), or by deleting its file in a pull
request that merges. An owner's override of a hold does not retire a guard that is still in the repo: an
override often answers a false hold (a rename, a reformat), so the guard stays and is marked `lax_suspect`
to look at again (pipeline-rethink review, 2026-12-07). Retiring:
- needs a reason;
- sets `retired_at`, `retired_reason` and `retired_by_pr`;
- shows the guard under "Guards removed" in the console.

A guard is never left dangling. When a person's pull request that deleted a guard merges with no
retirement, the guard is retired with the reason "deleted in #N" and counted, so the console still
shows it.

Guards are tracked per test file in release 12 (`test_name` is empty until the verify action reports
names): a skip or a removed assertion anywhere in a guard's file counts, and the re-sample's precision
numbers include that. The item is the twelfth, the most a check stores (0127 Consequences). Test paths come from one shared
rule (`_shared/test-paths.ts`), mirrored in `verify.mjs` with a parity test, and Dart (`_test.dart`)
is added.

### 3. The quality gate reads the guard (flag `fix_guard_gate`)
A new quality check, `guard`, reads the fix's newest `fail_to_pass` gate:

| Proof | Check |
|---|---|
| proven (`fail_to_pass`) | pass |
| the agent said no test can show it | asks a person, with the agent's reason |
| `passes_without_fix`, `fails_with_fix`, a base run that stopped before an assertion | fail |
| verify workflow not set up | not checked, with the setup link; never a pass |

The per-app policy `guard_policy` is `off`, `warn` or `require`, **default `warn`**: shown, never holds.
At `require`, every service merge path holds a fix without a pass or an owner's approval, exactly as the
quality gate holds today. A person merging from the console is unchanged (0083).

### 4. A recurrence that Mushi can prove reopens the report and flags the guard (flag `guard_recurrence_link`)
- **Deterministic signals reopen.** A Sentry or CloudWatch issue that fires again (the same issue or
  alarm id) already reopens its report (status `reopened`, `regressed_at`). fix-verifier's tick reads
  those reopens of the last day and records the recurrence below; the ingest paths are unchanged.
- **A ship never says "fixed" over a scan that still finds it** (lead, 2026-12-07, from yen-yen report
  57c9cffe). A finding only a re-scan closes (`security_check`, `ai_scan`) is not marked `fixed` by its
  own merge or by a release ship: the newest deterministic scan still finds it until the re-scan runs.
  - The report stays open with `custom_metadata.merged_fix` (when, which PR, own merge or release), and
    the Security page reads it as "merged, not live yet" or "re-test pending", as a `fixed` one did.
  - A release ship now re-tests too (before, only an own merge did).
  - The re-scan closes it as proven, as today. A marker older than a later reopen no longer counts.
  - Seen on 57c9cffe: the release scan set it `fixed` at 2026-12-05 23:14Z through release PR #698; the
    drift scan of 2026-12-06 05:42-05:43Z still listed 334 objects and could only note `still_open`
    under a report that read "Fixed".
- **The error fingerprint links, it does not reopen (release 12).** fast-filter stores a widget report's
  fingerprint: a hash of the error type plus the top three in-app frames (file and function, no line
  numbers) of its newest console error with a stack. A new report with the fingerprint of one closed as
  fixed (`fixed`, `resolved` or `verified`) gets `regression_of_report_id` and is a possible regression.
  The old report stays as it is: a console error in a widget report does not prove the reported bug is the
  old one (a lingering error shows in many reports). It earns a reopen only after a measured sample shows
  fingerprint matches precise (the sieve rule, as for person-PR holds in §2).
- **What a reopen records.** The fix attempt that shipped gets a `fix_regressions` row with the new
  signal `recurred_after_watch` (the 72-hour watch is unchanged). Its active guards become
  `lax_suspect`: the bug came back while its test still existed.
- **The embedding match never reopens.** It already marks the new report and writes the `regression_of`
  edge. It stays "possible regression", and a person confirms it.
- **No automatic hardening draft.** "Ask for a stronger test" is a person's action on the guard. It goes
  through Fix it, and so through the ask cap (0127 §4).

### 5. UI bugs get a Playwright guard inside the fix
- The shared fix contract (every agent kind) asks for the test before the fix, an assertion on what
  the user sees, the `mushi-report: <id>` marker, and, for a bug that only shows in a browser in a repo
  that already runs Playwright, a Playwright spec tagged `@mushi-guard`.
- The fix packet (MCP and `mushi work`) adds the report's `repro_timeline` as short steps inside the
  untrusted fence: pages opened (paths only, no query values), clicks, failed requests. The cloud-agent
  prompt keeps fix-worker's own report text for now (a follow-up).
- That spec is proven in the same pull request like any other test.
- `test-gen-from-report` reads the timeline, console and network summaries and adds the marker. Its QA
  story is created **disabled**, because the cloud runner skips `local` stories.
- Report text is untrusted, and so is a test made from it:
  - it is always a reviewed draft;
  - it uses only the app's own `baseURL`;
  - the secret scan runs on it;
  - a fork pull request runs no code on a worker.

### 6. Console and MCP (flag `bug_guard_registry`)
- **Fixes page tile:** "Bugs guarded by a test: **X of Y** fixed in 90 days". It opens:
  - the breakdown: proven by an assertion, proven by exit code only, no test possible (with reasons), none;
  - guards removed, with the override reasons;
  - "came back while guarded" (lax).
- **Report page, one line:** "Guarded by `<file>`, proven by an assertion on `<sha>`", or that it looks
  too lax, with **Feature removed** for an owner or admin. Nothing when the report has no guard.
- The guard policy (off, warn, require) is set on the tile by an owner or admin, with a reason, audited.
- **MCP `get_bug_guards`** is a follow-up: the routes exist, and the tool joins the catalog in a later
  release.
- The routes live in `api-more`. api keeps at least 20,480 bytes of upload headroom: what api loads of this
  ADR is two small pure modules (the ship rule and the recorded-path steps); the registry and the
  recurrence run in fix-verifier, never in api.

### 7. Rollout
*2026-12-24: the four stay with the operators (`operator-flags.ts`, ADR 0122). The condition below is not
met: the check has held no pull request yet, so its false-hold rate is not measured. They have no end date.*

- Four ring-0 flags: `bug_guard_registry`, `pr_check_bug_guards`, `fix_guard_gate`,
  `guard_recurrence_link`. Each is removed by 2027-01-06.
- With no `release_flags` row, the code's stage applies, so the flags need no data.
- Moving to everyone needs a measured false-hold rate under 10% (holds overridden ÷ holds) over at least
  10 held pull requests.
- Four additive migrations, each with a rollback note:
  1. `bug_guards`;
  2. `project_settings.guard_policy` and the new `fix_regressions` signal `recurred_after_watch`
     (a retired guard keeps its reason on its own row, so no `guard_removed` signal; the local red-green
     result as data is a follow-up, so no `fix_attempts.proof` yet);
  3. `reports.error_fingerprint` and `regression_of_report_id`, with a `lock_timeout`;
  4. the fingerprint index, built `concurrently` in its own file.

## Rejected
- **Requiring a proven guard for every merge.** 0083's reason still holds: most host repos have no
  verify workflow, so nothing would merge. Require is per app and opt-in.
- **A naming convention as the link** (`issue-123.spec.ts`). It proves nothing, and long-lived suites
  moved away from it.
- **Counting a marker as a guard.** An agent can tag any passing test.
- **Skipping a flaky guard (quarantine by skip).** A guard that flakes runs non-blocking and keeps its
  history. One that fails every time is the regression.
- **Healing a guard automatically.** A heal that changes an assertion hides the bug behind a green
  check; this is exactly what the `guards` item holds.
- **A model judging whether a guard is good enough.** The signals are code's: fail-to-pass by
  assertion, recurrence while guarded, and (later) a mutation sample (BL-101).
- **Reopening on an embedding match.** Similar text is not the same bug.
- **Mushi running the host's tests.** It needs the host's secrets and toolchain, and moves their code
  (0035, 0034).

## Consequences
- New table `bug_guards` (members read, service role writes) and three column additions; one new
  `pr_checks` item id, `guards`; one new quality check id, `guard`.
- An agent's or Mushi's pull request that deletes, skips or weakens a registered guard says Needs you.
  In Report only it posts `neutral`, so it blocks nothing until an app is in Block (0116).
- A person's pull request that does the same gets a note naming the guard and its report. The note's
  precision is counted (overridden or "Feature removed" vs kept) toward the 90% / 10-case bar.
- The verify action's result gains an optional `reason_checked`. Older Mushi deployments ignore it.
- Rollback:
  - set the flags to `off` (a `release_flags` row; no deploy);
  - the table and columns stay and are harmless;
  - each migration's header has its down path.
