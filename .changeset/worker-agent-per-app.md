---
'@mushi-mushi/cli': minor
---

`mushi work --daemon` runs the coding agent the console sets for each app (ADR 0080), not only the machine's default. A machine whose default is Claude Code can spend a Cursor account's credits on the apps set to Cursor: it reports `cursor_login` whenever `cursor-agent` is installed, checks Cursor's sign-in in the background and lists the account's models (`cursor-agent models`) for the console. An app whose agent is not installed, is signed out or is out of usage runs on the machine's default and says why. A spent account now pauses only the apps on that agent.
