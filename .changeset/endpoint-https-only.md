---
'@mushi-mushi/cli': minor
'@mushi-mushi/mcp': minor
---

Plain `http://` to another machine is now refused: the CLI and the MCP server send an API key or a sign-in token only to an `https://` endpoint, or to `http://` on the same machine (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`). This corrects the previous release's note that plain-http self-hosts keep working.

- **Your own server on another machine:** put it behind `https://` (a reverse proxy such as Caddy, or a tunnel) and set that address with `mushi config endpoint https://…` or `MUSHI_API_ENDPOINT`.
- **A devcontainer, a CI container or a LAN self-host you cannot put behind HTTPS:** set `MUSHI_ALLOW_INSECURE_HTTP=1`. It allows plain `http://` to a private-network address only (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `*.local`, `host.docker.internal`) and prints a warning, because anyone on that network can read the key. For the MCP server, put it in the server's `env` block.
- **A public host over plain `http://`** is refused, with or without the switch.

The refusal names the switch when the address is a private one. The VS Code extension follows the same rule (start VS Code with `MUSHI_ALLOW_INSECURE_HTTP=1` for a private-network address).
