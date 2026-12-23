---
'@mushi-mushi/cli': patch
'@mushi-mushi/mcp': patch
---

`mushi tdd gen` and `generate_tdd_from_story` say why no draft pull request was opened, for example when the app has no GitHub repo connected. Skip the pull request with `--no-pr`, or `openPr: false` in MCP.
