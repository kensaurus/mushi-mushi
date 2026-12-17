---
'@mushi-mushi/cli': minor
'@mushi-mushi/mcp': minor
---

The CLI and the MCP server send an API key or a sign-in token only to an `https://` endpoint, or to plain `http://` on the same machine (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`). An `http://` address of another machine, `*.local` names included, is refused with how to fix it; put a self-host on another machine behind HTTPS.
