---
'@mushi-mushi/cli': minor
'@mushi-mushi/mcp': minor
---

Routine upkeep: your coding agent tidies your app in small steps, such as removing a function nothing uses or giving copied code one place. It is off until a person turns it on in the console, and it needs a server that has it.

- `mushi code-health find` lists unused and copied code in the project you are in, with the tools the project already has. It sends nothing; with `--send` your app gets names, places and sizes, never code.
- `mushi upkeep next`, `open`, `send`, `prove`, `give-back` and `close` do one job. `send` refuses a change that is too large, loosens a test or touches sign-in, payments, data or CI. `prove` runs your finder, type check and tests before and after the change, and can run on another computer.
- The MCP tools `get_next_upkeep_job` and `finish_upkeep_job` let your agent take a job and give its result.
- `mushi work --daemon` takes an upkeep job on a Cursor lane when no bug waits and the app gives its jobs to a worker.
- Your project's commands for this stand in `.mushi/upkeep.json`.
