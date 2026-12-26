<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0165. A repository is known by GitHub's number of it, and its name follows

Status: Proposed (2026-12-25). Written by an agent; not accepted yet.
Date: 2026-12-25
Serves promise: N4 (ADR [0131](0131-the-experience-promise-and-seven-promises.md): what is shown agrees with reality)
Extends: ADR [0116](0116-mushi-check-on-every-pull-request.md) (the check on every pull request)
Related: ADR [0090](0090-tamper-evident-audit-trail.md) (the audit trail)

## Context

An app finds its GitHub repository by its name. When the repository is renamed, every delivery comes under a name
no app knows: no check on its pull requests, no CI rows, no merge from the console. And the old name becomes free. If
somebody else takes it, their deliveries match the app.

GitHub gives every repository a number that stays the same through a rename and a move.

## Decision

1. **`project_repos.github_repo_id` keeps the number.** It is filled by a signed delivery of the GitHub App when name
   and installation both match the row, or when a person connects the repository. The route for repository webhooks
   never fills it: the app's own people know its secret.
2. **The number goes first.** Before any handler runs, `settleRepository` reads which repository a delivery is about.
   An app that has, or had before a rename, this name with another number than the delivery's is left out of every lookup, also of the
   ones by pull request address. The name alone counts only while no number is stored.
3. **A rename moves the name in one transaction**, with one audit row per app (`repo.renamed`). It starts with the
   `repository.renamed` event, or with any later delivery whose number is known under another name, so a missed
   event heals itself. The name is always asked from GitHub, because a delivery can be late.
4. **An installation is never taken from a delivery.** When a repository moves to another account, its deliveries
   come under another installation. The row then says that somebody has to connect GitHub again. The connect flow knows
   the number, so the app keeps its row and its history.
5. **What moves:** the address in `project_repos`, `project_settings`, `organization_integration_settings` and the GitHub
   entry of `project_integrations`; the name in `fix_merge_gates`, `fix_merge_queue`, `release_trains`,
   `release_rollbacks`, `fix_reviews`, `pr_checks`, `bug_guards`, `ci_pull_requests`, `ci_cost_fix_jobs`,
   `ci_placement_watches` and `repo_housekeeping_items`; the address of pull requests that are not merged, of the
   ones that take a change back, and the link of a report that is being fixed.
6. **What stays:**
   - `ci_jobs`, `ci_runners`, `ci_runner_job_samples`, `ci_billing_daily` and `ci_workflow_runs`: a record of what ran
     and what it cost, under the name of that day. New rows come under the new name within minutes. The first two are too
     large for one transaction.
   - Merged pull requests: GitHub forwards their links, and a changed row would look like new work.
   - `work_lanes.repo`: the worker reports the remote of its clone, and it refuses work of any other repository. So a
     clone needs `git remote set-url origin <new address>` once. A conflicts lane that still reports the former name gets
     no claim but that command. The check in the CLI stays strict: it is what keeps a push out of the wrong repository.
   - `ci_commit_trees`: which files a commit holds, written again with the next runs under the new name.
   - `ci_runner_policies.hosted_allowed_repos` and `byok_keys.repo_reach`: a person's list and what a provider said its
     account reaches. The person changes the first; the next test of the key fills the second.

## Consequences

- The GitHub App has to subscribe to **Repository** events for a rename to arrive at once. Without them the next
  push, pull request or job moves the name.
- An app connected with a token only, without the App, has no number. It keeps working by name, and a person changes
  the name in the console.
- If the new name was already added by hand, that row goes on: it takes over the primary mark, the indexing switch when
  either row had it on, every former name and the list of files that were read. The old row stays, switched off.
- Changing the address by hand clears the number, and the next delivery fills it again.
- The console shows a rename for 30 days, and a missing connection until somebody connects again.
- An organization's default repository has no number of its own. It moves with an app of that organization that has one.

## Rejected

- **Take the new name from the event.** A delivery from before the rename would turn it back.
- **Take the new installation from the event.** It would give the app a key to somebody else's account.
- **Change every query to the number.** About a hundred places read the name, and most show it.
