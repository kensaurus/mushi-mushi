# Mushi Mushi plugin for Claude

The bug button for apps built with AI. A user taps it; you get the cause in plain English, with the file and line, and a fix prompt in Claude.

This branch holds only the plugin, for the Claude directory. The plugin lives at `plugins/mushi-debugger` on the [master branch](https://github.com/kensaurus/mushi-mushi/tree/master/plugins/mushi-debugger). Change it there, then copy the folder here.

What the plugin adds:

- The hosted Mushi Mushi MCP server (`https://kensaur.us/mushi-mushi/hosted-mcp/`). You sign in with OAuth; no keys.
- A `mushi-debugger` subagent that pulls reports, the diagnosis and the fix context.
- Skills for setup, triage, debugging, tests, SDK upgrades and a free live-site check.

- Docs: https://kensaur.us/mushi-mushi/docs
- Privacy: https://kensaur.us/mushi-mushi/privacy
- Support: https://github.com/kensaurus/mushi-mushi/issues
