---
'@mushi-mushi/mcp': patch
---

`submit_fix_result` records a run that ended without a pull request: set `verdict` (`already_fixed`, `wrong_repo`, `not_actionable` or `needs_human`) and put the reason in `summary`. `branch`, `filesChanged` and `linesChanged` are then not needed; without a verdict they are still required. Mushi resolves an already-fixed report and tells the linked Sentry issue what the agent decided.

What this means for every project with Sentry connected (ADR 0076): **verdict comments and archiving are on by default.** Mushi comments the reason and the report link on the linked Sentry issue, and archives it until it escalates when nothing in the code explains it. Turn either off on the Sentry card (What Mushi files from Sentry → When a fix agent opens no pull request) or with `PUT /v1/admin/projects/:id/sentry/policy`. Mushi writes only to issues in your app's own Sentry projects, and nothing at all when it cannot confirm which project an issue is in.

`search_mushi_docs` also knows the new Sentry page sections: only your app's Sentry issues are filed, noise such as web vitals and rage clicks goes to Signals, and the optional level, environment and event-count filters.
