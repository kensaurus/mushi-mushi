---
'@mushi-mushi/cli': patch
---

`mushi work` gives its coding agent the same fix contract as Mushi's cloud agents: reproduce the bug with a failing test first, fix it, run the focused tests and a typecheck, and end with an evidence footer listing each command and its result. "No test can show this bug" is a valid answer. A fix packet that ends with its own task no longer gives the agent a second, contradicting one.
