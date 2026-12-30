# Test Mushi MCP

Check that Mushi Mushi answers in this editor and that bug reports of this app can be read.

## Steps

1. Call `list_projects` and note the `name` and `id` of the user's app. The tool is missing when the connection is for one app only: go on with step 2.
2. Call `get_recent_reports { limit: 1 }`. An empty list is a valid answer.
3. Call `diagnose_setup`. It says whether the app has sent anything yet and what is missing.
4. Report back:
   - Connected, with the name of the app
   - The newest bug in one sentence, or that there is none yet
   - What `diagnose_setup` says is missing, with its next step
   - Any error, word for word

## Troubleshooting

- **UNAUTHENTICATED / 401**: sign in again. In Cursor, open the MCP part of its settings and press Connect next to Mushi Mushi. For the local server run `npx mushi-mushi login`, then restart it.
- **PROJECT_REQUIRED**: pass the `projectId` from `list_projects`.
- **A tool is switched off**: call `enable_toolset` with the toolset the answer names.
- **No tools listed**: switch the server off and on in the editor's MCP settings.
