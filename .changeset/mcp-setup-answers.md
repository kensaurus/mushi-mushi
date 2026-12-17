---
'@mushi-mushi/mcp': patch
---

`use_mushi` on a connection without `MUSHI_PROJECT_ID` now names the project the project tools use (the key's only project, or the one this folder's git remote points at), or says why none was chosen. `diagnose_setup` gives a reason whenever `healthOk` is false (`connection.healthReason`, with the HTTP status and the server's own message). When the server cannot read what its API key may do at start-up (offline, or an older server), it lists the read tools only and says so, instead of every tool; it stays read-only until it is restarted with the API reachable, or until `MUSHI_SCOPES` names the scopes.

A server pinned to one project (`MUSHI_PROJECT_ID` or the project `mushi login` saved, or `?project=` on the hosted URL) refuses a tool call that names another `projectId`, before the tool runs; leave `projectId` out, add a second server entry, or drop the pin to work across projects.
