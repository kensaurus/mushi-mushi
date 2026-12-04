---
'@mushi-mushi/cli': minor
---

`mushi work --daemon` now takes a combined fix: several reports a person picked in the console to ship together. The agent gets one prompt with a numbered section per report and is asked to fix every one; the commit and the pull request list a `Mushi report:` line for each. The daemon says so in its heartbeat (`takes: fix_together`); an older daemon is never offered one.
