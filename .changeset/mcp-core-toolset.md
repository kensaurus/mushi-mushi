---
'@mushi-mushi/mcp': minor
'@mushi-mushi/cli': patch
---

The MCP server starts with 12 tools instead of 94: the ones you need to go from "a user reported a bug" to "fixed in my editor" (`triage_next_steps`, `get_recent_reports`, `search_reports`, `get_report_detail`, `get_fix_context`, `submit_fix_result`, `transition_status`, `file_report`, `diagnose_setup`, `use_mushi`, `find_tools`, `enable_toolset`). Two new tools reach the rest: `find_tools` searches every tool by keyword, and `enable_toolset` turns a group on for the session (the local server tells your editor its tool list changed, so no restart). This is the new `core` preset and the default when `MUSHI_FEATURES` is unset; `mushi setup` now writes `MUSHI_FEATURES=core`. Existing values keep working: `all`, `vibe`, or a list of groups such as `triage,fixes,inventory,setup,docs` (the old default).

One server works for all your projects. Project tools take `projectId` as an id or a project name (`project` is accepted too). With no `MUSHI_PROJECT_ID`, a call that names no project uses the project connected to the git remote of the folder your editor opened, then the key's own project.
