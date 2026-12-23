---
'@mushi-mushi/cli': patch
'@mushi-mushi/mcp': patch
---

A person confirms that a fix works. `mushi reports verify` no longer changes a report: it says who can confirm, and exits 1. The MCP tool `transition_status` no longer offers `verified`. If a script used either, set `fixed` instead (`mushi reports resolve <id>`), and confirm in the console or let the reporter tap "it works".
