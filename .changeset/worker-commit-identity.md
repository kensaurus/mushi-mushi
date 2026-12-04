---
"@mushi-mushi/cli": patch
---

0.44.0 sandboxed workers could not commit; upgrade to 0.44.1. `mushi work` now gives each worktree a committer the sandbox can see: the machine's git identity, else the gh account's GitHub no-reply address, else "Mushi worker". Sandboxed git has no home folder, so a fix that passed its red-green check stopped at "Committer identity unknown".
