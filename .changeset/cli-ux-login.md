---
'@mushi-mushi/cli': patch
---

`mushi ux upload`, `mushi ux scorecard` and `mushi ux clips --release` now get your login, as their own messages promised; before, they answered that you were not signed in. Ctrl+C on `mushi ux` waits until the run has stopped its agent and dev server.
