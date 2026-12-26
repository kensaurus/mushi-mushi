# Pull requests

Source: https://kensaur.us/mushi-mushi/docs/admin/repo

---
title: Pull requests
description: The Pull requests page in the Mushi Mushi console lists open pull requests in connected GitHub repos, with fix branches, CI status and what each fix agent did.
---

# Pull requests

**Route:** `/fixes?view=prs` (the **Pull requests** tab of **Fixes**; the old `/repo` and `/prs` addresses open it)

This page shows every open pull request in the GitHub repositories connected to
your Mushi Mushi app, the branch of every fix attempt with its CI status, and a log
of what the fix agents did. It is where code changes land.

---

## Summary

A banner and a snapshot strip come first. The counts are fix attempts:
**Branches** / **PRs open** / **CI passing** / **CI failing** / **Merged** / **Stuck**.
**PR open** counts every attempt with an open pull request, whatever CI says, the
same way the [Fixes](/admin/fixes) page counts.

The page has three tabs: **Pull requests**, **Activity** and **Clean up**.

---

## Pull requests tab

### Open pull requests

Every open pull request in the connected repos, fix or not, grouped by what you can do.
It lists the 30 most recently updated per repo; **Show more pull requests** reads 30 more,
up to 100. Each row shows its CI: **CI passing**, **CI failing**, **CI running** or **No CI**,
over every check on its latest commit, required or not.

Above the list, **Mushi check on pull requests** sets whether Mushi Mushi checks every pull
request: **Off**, **Report only** or **Block** (a change asks why). Each row shows its result. See
[Mushi check on every pull request](/admin/fixes#mushi-check-on-every-pull-request).

| Group | Shows |
|-------|-------|
| **Mergeable now** | Required checks passed; a Mushi Mushi fix also has an Opus **merge** verdict on its latest commit |
| **Needs a fix** | A required check fails, or Opus said **fix first**. Open the fix to send it back |
| **Hold** | Opus said **hold**: a person decides. Merge is disabled here; the fix page shows the findings |
| **Waiting** | CI or a review is still running, or the PR is a draft |

**Merge** asks you to confirm first. Nothing merges from this list on its own.

### Fix attempt branches

A closed panel under the open pull requests lists every fix attempt's branch as a
card. Filter by **All**, **PR open**, **CI passing**, **CI failing**, **Merged** or
**Failed**.

| Field | Description |
|-------|-------------|
| **CI badge** | Passing, failing, running or action required |
| **Branch name** | For a Cursor cloud agent, `<prefix>/MUSHI-<report id>-cursor-cloud`, with the prefix taken from the bug category |
| **PR link** | External link to the GitHub pull request |
| **Report summary** | Title and severity of the original report |
| **Files / Lines** | Diff size |
| **Category** | Bug category from the classifier |
| **Timeline** | A small graph of the fix agent's events on this branch |

---

## Activity tab

A log of fix events across the app, newest first. Filter by event type:

| Event | Description |
|-------|-------------|
| **Dispatched** | A fix run started for a report |
| **Branch** | Branch created |
| **Commit** | Commit pushed to the fix branch |
| **PR opened** | Pull request opened |
| **CI result** | CI checks completed |
| **Opus review** | The agent PR review gave its verdict |
| **Review follow-up** | An agent was sent back to fix the review's findings |
| **Completed** | Fix run succeeded |
| **Failed** | Fix run failed |

---

## Clean up tab

Deletes the branches Mushi Mushi made whose pull request merged or closed, closes Mushi Mushi's
own stale, replaced or held fix PRs, turns on GitHub's automatic branch deletion,
and restores a branch Mushi Mushi deleted. Nothing changes on GitHub from one click:
anyone who can edit the app asks for a list, an owner or admin approves exactly
that list (it expires after an hour) and runs it once, and Mushi Mushi checks every item
again when it runs.

| Rule | Why |
|---|---|
| No branch is ticked for you | GitHub cannot undo a deleted branch. Tick the ones you want gone, or press **Tick all** (up to 50) |
| A fix PR whose CI passes is never listed | It may still be merged |
| No fix PR is ticked for you either | Each row shows its CI and last activity; you choose, or press **Tick all** |
| Your ticks stay put | A refresh, or a list that is read again, never changes what you ticked or unticked |
| Each repo loads on its own | A big repo shows "Reading the branches and pull requests from GitHub" with the seconds, instead of timing the tab out |

**Run now** asks in a dialog that a refresh does not close.

---

## Managing the GitHub connection

**Repository settings**, a closed panel near the foot of the page, lists the linked
repos with their default branch, GitHub App and index status, and an **Open on
GitHub ↗** link. Its **Manage** link opens `/integrations/config`, where you
update the GitHub token, repository URL and default branch. You can also press **Edit** on a
linked repo here. A new default branch that GitHub does not have is refused, and the message
names the repo's real one.

### When a repository is renamed or moved

With the GitHub App connected, Mushi Mushi knows a repository by GitHub's number of it, so a rename does not break the
connection. The new name arrives with the next push, pull request or job, or at once if the App is subscribed to
**Repository** events. Linked repos shows the former name for 30 days, and the audit log keeps a `repo.renamed` row.
Open pull requests, checks and the merge queue move along; CI history stays under the name it ran with.

- **Moved to another account or organization:** the App has another installation there. Linked repos asks you to
  connect GitHub again. The app keeps its history.
- **A machine with a clone (`mushi work`, a worker):** a clone keeps the address it was made with, and a worker takes only
  work of its own clone's repository. Run `git remote set-url origin https://github.com/<owner>/<new-name>.git` in it once.
- **Connected with a token only:** change the address under **Edit repo** yourself.

---

## API

```bash
GET  /v1/admin/repo/overview?project_id=<pid>
GET  /v1/admin/repo/activity?project_id=<pid>&limit=100
GET  /v1/admin/projects/<pid>/pull-requests?limit=30          (1..100; hasMore says a repo had more)
POST /v1/admin/projects/<pid>/pull-requests/<owner>/<repo>/<number>/merge   { method }
GET  /v1/admin/projects/<pid>/repo-cleanup?shell=1             (decisions and restores, no repo lists)
GET  /v1/admin/projects/<pid>/repo-cleanup?repo=<owner/name>   (one repo's list)
```

---

## Related pages

- [Fix drafts](/admin/fixes) — full fix-worker run detail and streamed logs
- [Integrations](/admin/integrations) — configure the GitHub App connection
- [Reports](/admin/reports) — the source of dispatched fixes
