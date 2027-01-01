---
'@mushi-mushi/mcp': minor
---

The local server finds the key `mushi login` saved, also when your sign-in file holds several profiles. Before, it read only the old one-key file and said "No API key".

If `MUSHI_API_KEY` holds the SDK key, which can send reports but not read them, the server now uses the saved key for the same app and server, and its log says which one. Before, it started in setup mode with only the docs tools.

The server never reads another app's bugs by mistake. When the key is for another app than `MUSHI_PROJECT_ID`, it uses the key you saved for that app, or starts in setup mode and says which app the key is for and how to fix it.

"Fix the worst bug" works with the tools that are on by default. `triage_next_steps` and `use_mushi` now point at `get_fix_context`; before, they named `triage_issue`, which is off. `triage_next_steps` also finds serious open bugs older than the newest 100 reports, and reopened ones. When a step needs a tool that is off, it says how to turn it on.

`find_tools` no longer sends an agent on the hosted server to `enable_toolset`, which cannot change a hosted session. Its answer says how to turn a tool on: the local server names `enable_toolset`, the hosted server gives the whole server address to use.

`transition_status` also takes `severity`, `component` and `fixedHow` (what fixed it).
