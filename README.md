# Mushi Mushi plugin for Claude

The bug button for apps built with AI. A user taps it; you get the cause in plain English, with the file and line, and a fix prompt in Claude.

This branch holds only the plugin, for the Claude directory. The plugin lives at `plugins/mushi-debugger` on the [master branch](https://github.com/kensaurus/mushi-mushi/tree/master/plugins/mushi-debugger). Change it there, then copy the folder here, with two differences the directory needs from an organization it hasn't verified:

- skill frontmatter holds only `name`, `description` and `license` (no `triggers`);
- example keys are placeholders such as `YOUR_API_KEY`, never `"$SOME_API_KEY"` read from the shell.

What the plugin adds:

- The hosted Mushi Mushi MCP server (`https://kensaur.us/mushi-mushi/hosted-mcp/`). You sign in with OAuth; no keys.
- A `mushi-debugger` subagent that pulls reports, the diagnosis and the fix context.
- Skills for setup, triage, debugging, tests, SDK upgrades and a free live-site check.

- Docs: https://kensaur.us/mushi-mushi/docs
- Privacy: https://kensaur.us/mushi-mushi/docs/legal/privacy
- Support: https://github.com/kensaurus/mushi-mushi/issues
