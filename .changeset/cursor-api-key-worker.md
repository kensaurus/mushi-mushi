---
'@mushi-mushi/cli': patch
---

The local worker runs Cursor on a machine signed in with an API key: the sign-in check passes `CURSOR_API_KEY` to `cursor-agent status` (which ignores the variable), and Cursor runs (fixes, follow-ups, conflicts, audits) receive the key. Claude Code runs never do.
