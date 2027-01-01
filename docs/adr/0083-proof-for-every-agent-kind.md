# 0083. Every agent's fix is held to the same proof before Mushi merges it

Status: Accepted (2026-12-02). The owner approved the pipeline-safety plan on 2026-12-02 ("All of it, safety first"), including superseding Accepted ADRs where the plan needs it. It amends [0035](0035-verified-fixes-merge-on-proof-not-on-a-verdict.md) (which PRs fix-verifier checks, and the harness rule of gate 5), [0041](0041-merge-when-ready-queue.md) and [0044](0044-release-trains-batch-approved-fixes.md) (what the queue and the trains merge), [0048](0048-local-workers.md) (what `mushi work` checks and writes before it opens a PR) and [0055](0055-decide-for-me.md) ("CI not red" no longer includes "no CI at all").
Date: 2026-12-02

## Context

Mushi Mushi merges fixes written by several kinds of agent: cloud agents (Cursor, GitHub's agent), the LLM fix path (`fix-worker`: `claude_code`, `llm`, `rest_fix_worker`), and local agents through `mushi work` or MCP (`mcp`). Before this ADR they were not held to the same proof:

- fix-verifier (ADR 0035) computed the fail-to-pass and test-weakening gates only for cloud agents' PRs. A local or LLM fix never got them.
- The Mushi verify workflow ran only on `cursor/`, `mushi/` and `copilot/` branches. Local workers and the LLM path name theirs `bugfix/MUSHI-<id>-…`, so it never ran on them.
- The merge queue, "Decide for me" and the release trains merged on the AI review's "merge" and CI that was not red. A repo with no CI at all is never red, so a fix merged there on the AI review alone. A PR that deleted a test, or changed the test runner's config so a test no longer ran, merged too: only fix-verifier's own merges looked.
- Test-harness files (`conftest.py`, `vitest.config.*`, a changed `test` script) were not protected paths, so an agent could make a red test pass by changing how tests run.
- `mushi work` opened its PR on the agent's word. The PR body was the last six lines of the agent's chat.

## Decision

**One contract for every fix agent** (`_shared/fix-agent-contract.ts`, with a byte-identical MIT copy in the CLI). The local prompt, the cloud-agent prompt and the fix packet embed the same steps: reproduce it or write a failing test first; fix the cause; run the focused tests and the typecheck; end with an evidence footer of commands and results. "No test possible" is a valid, visible answer, never a failure. Every fix PR's body is built from the same template (`fixPrBody`): what broke, what changed, how it was checked.

**Every agent kind's PR gets the proof gates.** fix-verifier scans cloud agents, the LLM fix path and `mcp` (`VERIFIED_FIX_AGENTS`). The verify workflow template also runs on any branch that names a Mushi report (`contains(github.head_ref, '/MUSHI-')`).

**Gate 5 also protects the test harness** (0035 gate 5, `fix-verify.ts` `harnessTouched`): `conftest.py`, `pytest.ini`, `tox.ini`, the pytest sections of `pyproject.toml` and `setup.cfg`, `(vitest|jest|playwright|karma|cypress).config.*`, vitest workspaces, setup files, `.mocharc*`, the `test:` block of `vite.config.*`, and a changed `test` script or runner block in `package.json`. An ordinary `pyproject.toml` or `package.json` edit is not flagged.

**No service merge without CI.** The merge queue, "Decide for me" (which queues) and the trains hold a PR whose head no check run or commit status tested, with the reason "No CI check ran on this commit…". `gated-merge.ts` refuses it too (`NO_CI`), so no service path can skip the rule. An app can allow it with **Merge without CI** (`project_settings.merge_without_ci`, off by default, migration `20261202160000`). A failed read of the setting is "no". The queue panel shows each row's proof state: proven (a fail-to-pass check passed), no test (the agent said none was possible), failed, or not run.

**No service merge of a PR that weakens tests.** `gated-merge.ts` runs the protected gate (gate 5) on every service merge, whatever agent wrote the PR: no deleted or weakened test, no skip marker, no CI config, test-harness, protected-path or lockfile change (a lockfile is allowed when the report is about that dependency). A refused PR is held with the reason (`TESTS_WEAKENED`); the console labels it "tests weakened". In a train, each member is checked on its own diff; a refused member is held instead of being queued again, so the next train does not take it. A GitHub read failure waits and retries. Console merges by a person are unchanged.

**A local red-green check before `mushi work` pushes** (`packages/cli/src/commands/red-green.ts`). It runs the tests the agent added or changed with the fix, then with the changed source files as they were on the base branch, and puts the files back in `finally`. It runs vitest or jest (the package's own binary under `node_modules`), `node --test`, `python -m pytest` and `go test`. A test goes to the runner of the package.json script that names it (or its folder), else `node --test` when it imports `node:test`, else the package's runner (amended 2026-12-05: a repo with vitest ran its `node --test` guard tests through vitest). A runner that reports no test files for the named test (outside its include) proves nothing: the result is skipped, never "fails with the fix". The commit body and the PR say what it saw. A test that passes without the fix, or fails with it, flags the PR "Needs a careful review". No test, or no runner it knows, is a visible skipped state. It is advisory: it never stops the push, because CI, the verify workflow and the gates above decide the merge.

## Rejected

- **Requiring a passing fail-to-pass check for every merge.** Most host repos have not installed the verify workflow, so nothing would merge. The proof state is shown on each queue row and enforced where 0035 already enforces it (verified automatic merge).
- **Blocking the push on a failed local red-green check.** A local runner can fail for reasons of the machine (a missing service, a different OS), and a blocked push loses the agent's work. The result is written down and flags the PR instead.
- **Checking only the train PR's combined diff.** A dependency fix's lockfile would then fail every train it rode in; each member's own diff, with its own report, decides.

## Consequences

- A repo with no CI stops getting automatic merges until it adds CI or turns on Merge without CI. The queue row says why.
- A fix that deletes or weakens a test is held, in every path, until a person merges it from the console or the agent undoes that change.
- Each service merge reads the PR's files once more from GitHub (up to 3 pages).
- Local and LLM fixes now count against fix-verifier's per-tick limit (10 a tick, 3 per app), so cloud fixes may wait a tick longer on a busy app.
- `mushi work` takes up to two test runs longer per fix (each capped at 5 minutes).

## Amendment (2027-01-01): the setup rules also run before the push

Accepted by Kenji 2027-01-01. A pull request's checks run before a person has read it. So the part of gate 5 about what runs by itself (CI config, test harness, git hooks and install scripts, check settings, lockfiles: `setupProblems` in `fix-verify.ts`) is also asked before the code of `fix-worker` and `test-gen-from-report` is pushed (`_shared/fix-upload-guard.ts`). A refused fix ends as `needs_human` with the files named, and no automatic path tries it again. A fix for an AI scan finding may still write the file the finding names, and a fix for an advisory the lockfile or CI file that pins the package.

Unchanged: a deleted or weakened test, a skip marker, a snapshot or a protected path still opens as a draft and waits for a person. Agents that push by themselves (cloud agents, `mushi work`) are refused at the merge only.
