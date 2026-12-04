---
'@mushi-mushi/cli': patch
---

Worker: the sandbox starts each coding agent (Cursor CLI, Claude Code) by the real file it had when the worker started. A Cursor CLI update made outside the worker repoints `~/.local/bin/cursor-agent` at a new version folder the open sandbox does not show, so every run failed with "spawn cursor-agent ENOENT" until the worker restarted. Runs now keep the version the sandbox was checked with; a restart picks up the new one.
