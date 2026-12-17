# Changelog

## Unreleased

- The server address and transport are read only from your own user settings.
- The API key is stored with the server it was saved for; a changed server asks for a key.

## 0.17.0

- Initial release.
- Registers the Mushi MCP server with VS Code agent mode via
  `vscode.lm.registerMcpServerDefinitionProvider` (stdio + hosted HTTP transports).
- API key prompt stored in VS Code SecretStorage.
- `Mushi Mushi: Use the read-only demo (no signup)` command for keyless trial.
