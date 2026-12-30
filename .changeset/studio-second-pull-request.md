---
'@mushi-mushi/ux': patch
---

In the studio (`mushi ux`), changes that a run keeps after its pull request can be sent too. They go to the same pull request while it is open. After it is merged they go to a new one that holds only those changes, also after a squash merge. If they do not fit on the newest version of your app, the studio names the files and sends nothing. When part of a run does not reach the Mushi Mushi console, the studio's page now says so and why, not only the terminal.
