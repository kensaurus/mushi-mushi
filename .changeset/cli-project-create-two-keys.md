---
'@mushi-mushi/cli': minor
---

`mushi project create` now makes two keys, as `mushi init` does: a send-only key (`report:write`) for the app's `.env.local`, and a key that can also read reports in your own CLI config, where your editor's MCP server finds it. `.env.local` is written readable by you only, and the command warns when git does not ignore it.
