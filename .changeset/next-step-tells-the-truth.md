---
'@mushi-mushi/mcp': patch
---

`triage_next_steps` no longer asks an agent to unblock bugs that are already fixed or dismissed, and it lists an open bug even when its last automatic fix was refused. A `projectId` the key cannot open now answers "not found" with the projects it does open. It used to answer an empty list, which read as "nothing needs your attention".
