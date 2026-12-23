---
'@mushi-mushi/plugin-sdk': patch
---

`createMushiClient` works: `fetchReport`, `comment` and `setStatus` answered 404 on every call. A comment is a team note, or a reply to the reporter with `visibleToReporter: true`. The client needs a key with the `mcp:write` scope.
