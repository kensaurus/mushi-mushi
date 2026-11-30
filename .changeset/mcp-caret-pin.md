---
'@mushi-mushi/mcp': patch
'@mushi-mushi/cli': patch
---

Editor setups now install the MCP server as `@mushi-mushi/mcp@^0.33` instead of one exact patch such as `0.33.1`. Your editor picks up bug fixes in 0.33.x without an edit to its config. A new 0.x minor can break things, so it still waits until you re-run setup or `mushi upgrade`. The config never says `@latest`. An exact version you pass in is still accepted.
