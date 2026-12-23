---
'@mushi-mushi/cli': patch
---

`mushi reset` says where an app is deleted: in the console, by an owner or admin. The command never deleted anything, although its help said it would. It ends with an error code, with `--json` too.
