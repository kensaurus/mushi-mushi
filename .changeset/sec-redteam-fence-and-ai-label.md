---
'@mushi-mushi/cli': patch
'@mushi-mushi/mcp': patch
---

Untrusted text is fenced the same way everywhere. `mushi work` puts the bug report in a `bug_report trust="untrusted"` block that its text cannot close or fake in any spelling, with credential shapes removed; a long report is cut inside the block, so the closing tag and the rules after it always stay. The stdio MCP server fences tool results the same way. Both use a byte copy of the server's helper.

`mushi work` marks what its agent writes as AI-generated: the `ai-generated` label and a first line on the pull request, and an `AI-generated:` trailer on its commits.
