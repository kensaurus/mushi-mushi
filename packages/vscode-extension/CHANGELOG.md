# Changelog

## Unreleased

- The read-only demo command and its two settings are gone. There is no public demo key, so the command could only show an error.
- The server address and transport are read only from your own user settings.
- The API key is stored with the server it was saved for; a changed server asks for a key.
- A key is sent only to an `https://` server, or to plain `http://` on this machine (`localhost`, `127.0.0.1`, `[::1]`). Start VS Code with `MUSHI_ALLOW_INSECURE_HTTP=1` to allow plain `http://` to a private-network address (with a warning).

## 0.17.0

- Initial release.
- Registers the Mushi MCP server with VS Code agent mode via
  `vscode.lm.registerMcpServerDefinitionProvider` (stdio + hosted HTTP transports).
- API key prompt stored in VS Code SecretStorage.
- `Mushi Mushi: Use the read-only demo (no signup)` command for keyless trial.
