---
'@mushi-mushi/cli': patch
---

`mushi billing status` shows your plan, usage, overage rate and spend cap. With `--json` it now prints the same fields as `mushi usage --json`, in place of the list of projects and plans.

- `mushi billing cap <usd>` no longer ends in an error after it has set the cap. Clearing the cap says that the plan's default cap can still apply.
- `mushi usage`, `mushi billing status` and `mushi billing cap` show the team of the configured project. With an account key they could show another team.
- When diagnoses are paused at the spend cap, `mushi usage` names the cap and how to raise it.
- On an annual plan, `mushi usage` shows when the included diagnoses reset and when the subscription renews. It showed only the renewal.
- `mushi tdd run` prints the id of the run it started.
