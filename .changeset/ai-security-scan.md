---
'@mushi-mushi/cli': minor
'@mushi-mushi/mcp': minor
---

New `mushi security scan`: fixed rules (no model) over the repo's agent skills, rules and settings, its MCP configs and the code that calls a model. `--user` also checks your own agent configs (printed, never sent). `--list-tools` starts the MCP servers in your own configs, checks every tool description and compares it with the pins you approved (`--approve-tools`); a repo's own servers start only with `--trust-repo-servers`. `--push` sends the rule, file, line and a label to Mushi, never your code. `mushi security tokens` shows where the app's model tokens went per stage and what would cut them. New MCP tools `run_ai_scan` and `list_ai_scan_findings`.
