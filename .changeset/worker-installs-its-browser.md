---
"@mushi-mushi/ux": patch
"@mushi-mushi/cli": patch
---

After an update, `mushi work` downloads the browser its captures need by itself, before a fix's screenshots start in the sandbox. A failed download now says why and which command to run, and `mushi-ux install-browser` does it on its own.
