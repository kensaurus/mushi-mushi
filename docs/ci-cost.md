# CI cost

## What and why

Mushi Mushi is a public repository. GitHub does not bill Actions minutes on standard GitHub-hosted runners for public repositories, Linux, Windows and macOS alike. So the CI here runs on `ubuntu-latest` (and `macos-26` for the iOS jobs), and that costs nothing.

Three things can still cost money or time, and `scripts/check-workflow-cost.mjs` checks them on every PR:

- **Larger runners bill even on a public repository.** A label such as `ubuntu-latest-4-cores`, `ubuntu-24.04-arm-large`, `macos-26-xlarge` or a runner `group:` is paid per minute. The check accepts only GitHub's standard labels.
- **A hung job holds a runner for up to 6 hours**, and the run queue behind it waits. Every job needs `timeout-minutes`.
- **Artifacts and caches count against storage**, and old runs pile up. Every `actions/upload-artifact` keeps at most 14 days.

## Why fork PRs stay off the owner's runners

The owner's other repositories run their CI on the owner's own machines (self-hosted runners through `vars.LINUX_RUNNER`), because those repositories are private and GitHub bills their minutes. Mushi does not, on purpose, and must not start:

- Anyone can open a pull request against a public repository. A `pull_request` workflow runs the code in that PR: its build scripts, its install hooks, its tests. On a self-hosted runner that is a stranger's code running on the owner's computer, on the owner's network.
- A self-hosted runner is not thrown away after the job the way a GitHub-hosted one is. What a job leaves behind (a changed toolchain, a background process, a credential cache) is still there for the next job, which may be a private repository's deploy.
- Fork PRs get no repository secrets, but that does not help here: the risk is the machine, not the secrets.
- GitHub's own guidance is not to use self-hosted runners with public repositories, for these reasons.

So every Mushi job names a standard GitHub-hosted label directly, never `vars.LINUX_RUNNER` or `vars.DEPLOY_RUNNER`. The repository has neither variable and no self-hosted runners. `publish-selfhost-images.yml` used the private repositories' runner expression until 2026-12-08; with the variable unset it always resolved to `ubuntu-latest`, and it now says so.

## The rules

These match `scripts/check-workflow-cost.mjs`. Rules 1 to 5 are checked mechanically.

1. Every workflow triggered by push or pull_request has a `concurrency` group. PR runs use `cancel-in-progress: true`; deploys never cancel.
2. Every job has `timeout-minutes`.
3. Every `actions/upload-artifact` sets `retention-days` of at most 14.
4. Schedules run at most once a day. A scheduled run that cannot reach its first test is set up or removed, not left red.
5. Every job's `runs-on` is one standard GitHub-hosted label (`ubuntu-latest`, `ubuntu-24.04`, `ubuntu-24.04-arm`, `ubuntu-slim`, `windows-latest`, `windows-11-arm`, `macos-26`, `macos-15-intel`, and so on): no larger runner, no runner group, no label list, no expression. This is the `larger` rule.
6. In review: do not re-run on push to `master` what the PR already proved, and gate heavy jobs by what changed with a job-level `if:`.

The private repositories also have a `hosted` rule (Linux jobs must use the owner's runner) and a `macos` rule (macOS only on release intent). Neither applies here: on a public repository standard runners are free, and moving to the owner's runner is exactly what the section above rules out.

## The required check runs in parts

`Build & Test` is the one required check of `ci.yml`. Until 2026-12-29 it was a single job of about 24 minutes. `pnpm test` took 15 of them, with the console tests (869 s) and the server tests (737 s) sharing one machine, and the job stopped at the first fault. Because runners are free here, the same steps now run side by side:

| Job | What it runs |
|---|---|
| `checks` | the full build and every repo check that is not a test |
| `types` | type check, lint, design rules, the MCP package |
| `tests` | the console tests in 3 parts, the server tests in 2 |
| `tests-other` | the tests of every other workspace, and the root scripts |
| `build` | the gate, named `Build & Test`: red unless every job above succeeded |

- In `checks` and `types` a check also runs after another one failed, so one red run names every fault.
- A new workspace is tested by `tests-other` by itself. A new repo check goes into `checks` as a step.
- Do not make a part a required check. The branch rule asks for the gate, and the gate asks for the parts.

## The guard

```bash
pnpm check:workflow-cost
```

It runs as a step in `ci.yml` › `checks`, after `pnpm install` (it parses YAML with the `yaml` package that `packages/server` already depends on), so it adds no job. Its tests are in `scripts/check-workflow-cost.test.mjs`, run by `pnpm test:scripts`.

`.github/ci-cost.json` says `"public": true`. The check does not take that on trust: on every run it asks GitHub whether the repository is public (`GITHUB_REPOSITORY` in CI, the `origin` remote locally). If GitHub does not answer "public", for any reason (private, internal, an error, no network), the check exits 2 and the build fails. A copy of this config in a private repository can never switch the billing rules off.

A finding prints as `✖ <file> › <job> [rule] message`. Fix it. If it really has to stay, allowlist it in `.github/ci-cost.json` with a reason:

```json
{ "public": true, "allow": [ { "file": "ci.yml", "rule": "timeout", "job": "build", "reason": "why this is fine" } ] }
```

Omit `job` for a workflow-level rule (`concurrency`, `schedule`). An entry that no longer matches anything is reported as stale; delete it. The allowlist is empty today.
