---
'@mushi-mushi/cli': minor
---

The local worker scores a fix's screens on its branch (ADR 0112). With the bubblewrap sandbox on, it takes `screens_branch` claims: it checks out the fix's merge-base and head, installs and serves each in the sandbox with the app's serve command and no secrets, captures the same pages in the same sandbox, and uploads both sides into the claimed run. Without the sandbox it never takes one.
