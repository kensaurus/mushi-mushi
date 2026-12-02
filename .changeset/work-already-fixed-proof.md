---
'@mushi-mushi/cli': patch
---

`mushi work` closes a report the agent calls "already fixed" only when the commit the agent names is on the base branch, was committed after the report was filed, and changes a file the report names. Before, any commit on the base branch closed it, however old. Without that proof the run ends as a verdict, says what was missing, and the report stays open for a person.
