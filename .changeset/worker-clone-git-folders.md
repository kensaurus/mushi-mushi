---
'@mushi-mushi/cli': patch
---

The local worker checks its clone's git folders after every sandboxed command, and stops a run that left anything there but plain files and folders.
