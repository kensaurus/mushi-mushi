---
"@mushi-mushi/cli": minor
"mushi-mushi": patch
"create-mushi-mushi": patch
---

The terminal says what to do next.

- An error from the server ends with one line to run: sign in again, make a key that may change things, check the connection. A web page from a gateway is no longer printed as text.
- `mushi reports list` fits the terminal: two lines per bug with the whole id. In a pipe it is the same table as before. `--status resolved` finds fixed reports, and a status nobody knows is refused instead of finding nothing.
- An Expo app with Expo Router is told to edit `app/_layout.tsx`. Before, it was `App.tsx`, which such an app never runs.
- `mushi setup` without `--ide` sets up Claude Code when the folder or the terminal is Claude Code's and has no `.cursor` folder.
- `mushi connect` after the setup uses the project and server that were saved; `--project-id` and `--endpoint` are only for another one.
- `mushi login --project-id` tells the approval page which app it is for, and the page warns when the account in the browser cannot make a key for it.
- `mushi ping --json` ends with exit code 1 when the server answers that it is not well.
- The setup says what to do about a key it cannot use. Before, it asked you to report a bug. `mushi init` then ends with exit code 2 (or 3 when the server cannot be reached), where it was 1; `npx mushi-mushi` still ends with 1.
