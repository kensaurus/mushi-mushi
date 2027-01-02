# Fix selected together

Source: https://kensaur.us/mushi-mushi/docs/admin/fix-together

---
title: Fix selected together
description: "Tick several bugs or security findings and get one pull request that fixes them all, with a result that says what went in and what stayed out."
---

# Fix selected together

**Where:** Bugs → tick two or more → **Fix selected together**. Is it safe to ship? → tick two or more → **Fix N together**, or **Fix all**.

Five findings that belong together should ship as one change: one pull request, one review, one merge. Tick them and Mushi Mushi has all of them fixed in one pull request.

## Start it

1. Tick the findings on Bugs, then press **Fix selected together** on the bar above the list.
2. Pick who fixes them:
   - **Your worker: _lane name_**: one of your own worker lanes for this app (`mushi work --daemon`). It takes the fix after what it is working on now.
   - **Mushi cloud**: Mushi Mushi's cloud fix starts it now. It looks up the code for each finding on its own, by that finding's words and page, so every finding's files are in front of the agent. It reads up to 4 more files for each extra finding, 16 at most.
3. Press **Start the fix**.

On **Is it safe to ship?**, **Fix N together** and **Fix all** start at once and use your worker when one can take it, else Mushi cloud.

A worker lane whose machine runs an older Mushi CLI shows "update Mushi on that machine to use it". Update it with `npm i -g @mushi-mushi/cli@latest` and restart `mushi work --daemon`. Until then, pick Mushi cloud.

## One agent run per finding, on Cursor

When Mushi cloud fixes this app with a Cursor agent, each finding gets an agent run of its own. The runs go one after another on one branch, so each agent looks at one finding with fresh eyes and builds on the fixes before it. Mushi Mushi opens the pull request after the last run. The fix's timeline shows which finding is being worked on.

- A finding whose agent changed nothing, or stopped, stays out of the pull request. The pull request names it under **Not fixed here**, it goes back to open with the reason, and merging never marks it fixed.
- If no finding was fixed, there is no pull request.
- A run gets up to 60 minutes. Several findings take longer than before, because the runs wait for each other.
- If the Cursor account runs out in the middle, the fixes that are done still ship.

A worker lane, Mushi Mushi's own fixer and GitHub's agent fix all the findings in one run. So does Cursor when the app's setting asks for a branch without a pull request, or when the first finding already has an open pull request to continue.

## The result

The same dialog turns into the result:

- **The status line**: how many pull requests, for how many findings, and where they run.
- **Going in**: each finding, with its pull request ("Pull request 1 of 2, with 3 other findings").
- **Skipped**: each finding left out, and why:

  | Reason | What it means |
  |---|---|
  | Already being fixed in PR #N | It has an open pull request or a running fix. |
  | A local worker is fixing it right now | A worker lane holds it. |
  | Already closed | It is fixed or dismissed. |
  | Not fixable yet | No person reported it yet, it is a feature request, or a merged fix already closed it. |
  | No GitHub repository | Link one in Settings first. |
  | Its code is in another repository | Its earlier fix went to another of the app's repositories. Fix it on its own. |

- **Not started**: a fix Mushi Mushi could not queue or start, with the reason. Try again.

**Open Fixes** shows the run. Each finding's page shows the pull request too.

## How many go in one pull request

At most 6 findings go in one pull request, so the agent gives each its full attention and the review stays readable. Pick more, and Mushi Mushi makes the fewest pull requests of about equal size, and says so. One request takes up to 20 findings.

## What happens to each finding

Each finding keeps its own fix row, pointed at the pull request that fixes them all:

| The pull request | Every finding in it |
|---|---|
| Opens | moves to Fixing, with the link; its reporter hears it |
| CI fails | shows the failed check |
| Merges | is marked fixed; its reporter hears it; a security finding is re-tested |
| Closes without merging | goes back to open |
| Is folded into a batch PR | stays in Fixing behind the batch |
| Is reverted | shows the revert |

A finding inside an open combined pull request has no "Fix it" of its own: close that pull request first. Closing one finding's report drops it from the run; closing the first finding's report stops the run.

## From your editor or a script

A key asks for one fix at a time (`dispatch_fix`), and a person approves it in the console. Starting one pull request for several findings is a console action.

See [ADR 0111](https://github.com/kensaurus/mushi-mushi/blob/master/docs/adr/0111-fix-selected-findings-together.md) for the design.
