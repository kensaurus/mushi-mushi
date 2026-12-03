---
'@mushi-mushi/cli': patch
---

With `"cursorApiKey": true` in the worker config (or `--cursor-api-key`), the local worker runs Cursor on a machine signed in with an API key: the sign-in check (`cursor-agent status`) and Cursor runs (fixes, follow-ups, conflicts, audits) receive `CURSOR_API_KEY`. Without the opt-in the key is never handed to an agent. Claude Code runs never get it.
