---
'@mushi-mushi/mcp': patch
---

`use_mushi` on a connection without `MUSHI_PROJECT_ID` now names the project the project tools use (the key's only project, or the one this folder's git remote points at), or says why none was chosen. `diagnose_setup` gives a reason whenever `healthOk` is false (`connection.healthReason`, with the HTTP status and the server's own message). When the server cannot read what its API key may do at start-up, it lists the read tools only and says so, instead of every tool.
