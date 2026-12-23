---
'@mushi-mushi/cli': patch
---

`mushi doctor --auth` no longer calls a working key invalid. Its "Saved credentials valid" check asked the server in a way it never answers, so it failed for everyone.
