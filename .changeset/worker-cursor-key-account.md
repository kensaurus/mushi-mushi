---
'@mushi-mushi/cli': patch
---

A worker that runs Cursor on an API key (`cursorApiKey: true`) now checks the key's account with Cursor's account endpoint. `cursor-agent status` only knows a browser sign-in, so such a worker waited for a sign-in forever. The key no longer goes on a command line for the check.
