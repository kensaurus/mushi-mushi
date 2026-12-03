# Mushi Mushi plugin for Claude

The bug button for apps built with AI. A user taps it; you get the cause in plain English, with the file and line, and a fix prompt in Claude.

This branch holds only the plugin, for the Claude directory. The plugin lives at `plugins/mushi-debugger` on the [master branch](https://github.com/kensaurus/mushi-mushi/tree/master/plugins/mushi-debugger). Change it there, then copy the folder here, with two differences the directory needs from an organization it hasn't verified:

- skill frontmatter holds only `name`, `description` and `license` (no `triggers`);
- example keys are placeholders such as `YOUR_API_KEY`, never `"$SOME_API_KEY"` read from the shell.

What the plugin adds:

- The hosted Mushi Mushi MCP server (`https://kensaur.us/mushi-mushi/hosted-mcp/`). You sign in with OAuth; no keys.
- A `mushi-debugger` subagent that pulls reports, the diagnosis and the fix context.
- Skills for setup, triage, debugging, tests, SDK upgrades and a free live-site check.

## Where your data goes

- **The hosted MCP server**, `https://kensaur.us/mushi-mushi/hosted-mcp/`: what Claude asks of your Mushi Mushi projects, and the reports, diagnoses and fix context it reads back. Mushi Mushi keeps the MCP calls with your project's data.
- **The Mushi Mushi API**, through the `mushi` CLI (`npx mushi-mushi`) that the setup, debug, test and triage skills run: your project id and key, the commands you run, and for `mushi keys add` the AI provider key you choose to store (it reaches the CLI through `MUSHI_BYOK_KEY`, never the command line). The API is hosted on Supabase (`dxptnwrhwsqckaftyymj.supabase.co`).
- **The free live-site check** sends the URL you give it to the Mushi Mushi API, which crawls it.
- `npx playwright`, run by the test skill, works on your computer.

Reports and everything attached to them are kept for your plan's window (Free 30 days, Builder 90, Studio 180). The [privacy policy](https://kensaur.us/mushi-mushi/docs/legal/privacy) has the full list, the sub-processors and how to delete your data.

- Docs: https://kensaur.us/mushi-mushi/docs
- Privacy: https://kensaur.us/mushi-mushi/docs/legal/privacy
- Support: https://github.com/kensaurus/mushi-mushi/issues
