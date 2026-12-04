---
'@mushi-mushi/mcp': minor
---

New MCP tools `run_ai_probes` and `get_ai_probes`: send Mushi's fixed prompt-injection probes to your app's own model endpoint and read the result. Each reply is graded by code (got through, held, needs you, did not run). Probes run only on an endpoint whose host you proved and that a person agreed to in the console, at most 30 probes an app an hour.
