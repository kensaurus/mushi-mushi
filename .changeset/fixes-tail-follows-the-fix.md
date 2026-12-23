---
'@mushi-mushi/cli': patch
---

`mushi fixes tail --report-id <id>` works again: it looks up the fix that is running for the report and follows it to the end. It ends with an error code when the fix failed, and says so when no fix is running.
