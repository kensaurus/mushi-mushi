# Fix a Bug with Mushi

Look into a bug from Mushi Mushi and fix it in this project, with the user's yes before anything changes.

## Prerequisites

- To link the pull request and mark the bug fixed, the connection needs the `mcp:write` scope. Reading needs `mcp:read` only.
- You must confirm what you will change with the user before you start.

## Steps

1. **Triage first**: run `/triage-mushi-report` for the report. Do not skip this.
2. After the findings, ask: "Shall I fix it here?"
3. On a yes, call `get_fix_context { reportId: "<id>" }`, make the change in this project and run its tests.
4. When the user has a pull request for it, link it: `submit_fix_result { reportId: "<id>", prUrl: "<url>", ... }`.
5. Once the fix is live, and only with the user's yes, mark it fixed:
   ```
   transition_status { reportId: "<id>", status: "fixed" }
   ```

## When Mushi Mushi's own agent should write the fix

`dispatch_fix { reportId: "<id>" }` starts it and opens a draft pull request; `get_fix_timeline { fixId: "<fixId>" }`
shows how far it is. Both are off until the user turns the `fixes` toolset on: `enable_toolset { toolset: "fixes" }`
does it, or says which address to put into the MCP settings.

## Safety

- `dispatch_fix` always opens a draft PR. Never merge it (`merge_fix`) without the user's explicit go-ahead.
- Never dispatch a fix for `severity: critical` reports without also sharing the blast radius.
- If `dispatch_fix` returns an error, do not retry automatically — surface the error and ask the user what to do next.
