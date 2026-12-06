---
"@mushi-mushi/mcp-ci": patch
---

`spec-drift` now posts its result for the pull request's head commit when the workflow gives no `commit-sha`. Before, it used `GITHUB_SHA`, which on a `pull_request` event is GitHub's test merge commit, so the result could never be matched to the commit Mushi check reads. Pushes and an explicit `commit-sha` are unchanged.
