---
"@mushi-mushi/mcp": patch
"@mushi-mushi/cli": patch
---

`get_fix_context`, `get_report_detail` and `get_report_evidence` return the warnings the bug page shows about a report's own text: `ai_addressed_text` (it speaks to an AI), `risky_command_text` (it names a risky command) and `agent_file_text` (it asks for a change to a file that steers a coding agent or runs by itself). `get_fix_context` also has them at the top of `fixPrompt`. Each is `null` when nothing was found, which is not proof that there is nothing. `mushi reports show` prints them above the report, and `mushi work` does the same in the prompt for your local agent.
