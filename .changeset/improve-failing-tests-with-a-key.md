---
'@mushi-mushi/cli': patch
'@mushi-mushi/mcp': patch
---

`mushi tdd improve` and the MCP tool `improve_qa_story` work with an API key that has the `mcp:write` scope; before, both were always refused. A project can run it 6 times a day, and it counts toward the daily limit for generated tests.
